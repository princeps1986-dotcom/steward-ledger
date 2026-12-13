// 보고서 클라우드 업로드(주별·월별 집계 표 → 열람 웹사이트의 Worker → R2). 사용자가 [클라우드에 저장]을 누를 때만 인터넷에 접속합니다.
// 연결 정보(주소·서비스 토큰)는 DPAPI로 잠가 cloud-config.bin에 둡니다(평문 금지). 화면에는 토큰 값을 절대 돌려주지 않습니다.
// Electron 없이 시험할 수 있도록 seal/open/fetch를 받아 씁니다(src/services/cloudUpload.test.ts).
const fs = require('node:fs/promises');
const path = require('node:path');
const { writeKeyFile } = require('./pcKey.cjs');

const MAX_BYTES = 2 * 1024 * 1024;
// Worker(report-viewer)와 같은 규칙
const KEY_RE = /^(weekly\/(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})|monthly\/(\d{4}-\d{2}))\.json$/;
const TIMEOUT_MS = 20_000;

/** 주소: https만(개발 확인용으로 localhost는 http도). 끝의 / 는 뗍니다. 틀리면 null */
function normalizeEndpoint(text) {
  try {
    const u = new URL(String(text || '').trim());
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) return null;
    if (u.username || u.password || u.search || u.hash) return null;
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

/** 화면이 넘긴 보고서를 그대로 믿지 않고 이름·크기·모양을 확인합니다. 통과하면 '', 아니면 사유 */
function checkReport(key, body) {
  const m = typeof key === 'string' ? KEY_RE.exec(key) : null;
  if (!m) return '보고서 이름이 올바르지 않습니다.';
  if (typeof body !== 'string' || Buffer.byteLength(body) > MAX_BYTES) return '보고서가 너무 큽니다.';
  let r;
  try {
    r = JSON.parse(body);
  } catch {
    return '보고서 형식이 올바르지 않습니다.';
  }
  const p = r && r.period;
  const same = m[4] ? r.kind === 'monthly' && p && String(p.start).slice(0, 7) === m[4] : r.kind === 'weekly' && p && p.start === m[2] && p.end === m[3];
  if (!r || r.schema !== 1 || !same || !Array.isArray(r.columns) || !Array.isArray(r.rows)) return '보고서 형식이 올바르지 않습니다.';
  return '';
}

function statusError(status) {
  if (status === 401 || status === 403) return '클라우드 인증에 실패했습니다. [관리]의 클라우드 연결 정보를 확인하세요.';
  if (status === 413) return '보고서가 너무 큽니다.';
  return `업로드하지 못했습니다(코드 ${status}).`;
}

/**
 * dir: 저장 폴더(userData) · seal(text)→Buffer, open(Buffer)→text: DPAPI · fetch: net.fetch · log: 상태 코드만 남김
 */
function createCloudStore({ dir, seal, open, fetch, log = console }) {
  const file = path.join(dir, 'cloud-config.bin');

  async function load() {
    let buf;
    try {
      buf = await fs.readFile(file);
    } catch {
      return null;
    }
    try {
      const c = JSON.parse(await open(buf));
      return c && typeof c.endpoint === 'string' && typeof c.clientId === 'string' && typeof c.clientSecret === 'string' ? c : null;
    } catch {
      return null; // 다른 PC·계정에서 옮겨 온 파일은 풀리지 않음 → 다시 입력
    }
  }

  /** 화면에 보여 줄 상태(토큰 값 없음) */
  async function status() {
    const c = await load();
    return c ? { configured: true, endpoint: c.endpoint, clientId: c.clientId } : { configured: false, endpoint: '', clientId: '' };
  }

  /** 비밀값을 비워 두면 저장된 값을 그대로 씁니다(화면은 "저장됨"만 보여 주므로). */
  async function saveConfig(form) {
    const endpoint = normalizeEndpoint(form && form.endpoint);
    if (!endpoint) throw new Error('주소는 https://로 시작해야 합니다.');
    const clientId = String((form && form.clientId) || '').trim();
    let clientSecret = String((form && form.clientSecret) || '').trim();
    if (!clientId) throw new Error('서비스 토큰 ID를 넣으세요.');
    if (!clientSecret) clientSecret = (await load())?.clientSecret || '';
    if (!clientSecret) throw new Error('서비스 토큰 비밀값을 넣으세요.');
    await writeKeyFile(file, await seal(JSON.stringify({ endpoint, clientId, clientSecret })));
  }

  async function request(c, url, init) {
    try {
      return await fetch(url, {
        ...init,
        // Access가 로그인 화면으로 돌려보내면(토큰이 틀림) 따라가지 않고 실패로 봅니다.
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'CF-Access-Client-Id': c.clientId, 'CF-Access-Client-Secret': c.clientSecret, ...(init && init.headers) },
      });
    } catch (err) {
      const msg = String((err && err.message) || err);
      log.warn('cloud request failed', /redirect/i.test(msg) ? 'redirect' : (err && err.name) || 'error');
      if (/redirect/i.test(msg)) return { status: 403 };
      throw new Error('클라우드에 연결하지 못했습니다. 인터넷 연결과 주소를 확인하세요.');
    }
  }

  async function upload(key, body) {
    const bad = checkReport(key, body);
    if (bad) throw new Error(bad);
    const c = await load();
    if (!c) throw new Error('클라우드 연결 정보가 없습니다. 관리자가 [관리] 메뉴에서 먼저 넣어야 합니다.');
    const res = await request(c, `${c.endpoint}/api/reports/${key}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body });
    log.info('cloud upload', res.status);
    if (res.status !== 200 && res.status !== 201) throw new Error(statusError(res.status));
    return { ok: true, key };
  }

  /** [연결 확인]: 서비스 토큰을 붙여 /api/health. 주소와 토큰이 함께 맞아야 통과 */
  async function health() {
    const c = await load();
    if (!c) throw new Error('클라우드 연결 정보가 없습니다.');
    const res = await request(c, `${c.endpoint}/api/health`, { method: 'GET' });
    log.info('cloud health', res.status);
    if (res.status !== 200) throw new Error(statusError(res.status));
    const j = await res.json().catch(() => null);
    if (!j || j.ok !== true) throw new Error('열람 웹사이트의 응답이 아닙니다. 주소를 확인하세요.');
    return { ok: true };
  }

  /**
   * 이메일 본인 확인 목록(보고서 웹 → Cloudflare Zero Trust 이메일 목록)에 넣기(add)·빼기(remove).
   * 연결 정보가 없으면 { skipped: true }(그 PC는 어차피 본인 확인을 쓸 수 없음).
   */
  async function verifyList(op, email) {
    const c = await load();
    if (!c) return { skipped: true };
    const res = await request(c, `${c.endpoint}/api/verify-emails/${encodeURIComponent(String(email))}`, { method: op === 'add' ? 'PUT' : 'DELETE' });
    log.info('cloud verify-list', op, res.status);
    if (res.status === 200) return { ok: true };
    if (res.status === 404 || res.status === 405) throw new Error('보고서 웹이 아직 이 기능을 모릅니다(보고서 웹 새 버전 배포 필요).');
    if (res.status === 502) {
      const j = await res.json().catch(() => null);
      if (j && typeof j.error === 'string') throw new Error(j.error);
    }
    if (res.status === 401 || res.status === 403) throw new Error(statusError(res.status));
    throw new Error(`코드 ${res.status}`);
  }

  return { status, saveConfig, upload, health, verifyList };
}

module.exports = { createCloudStore, checkReport, normalizeEndpoint, MAX_BYTES };
