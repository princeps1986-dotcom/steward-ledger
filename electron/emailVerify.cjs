// 이메일 본인 확인(보고서 웹 없이 PC 앱만으로).
// 1) verifyAccessJwt: Cloudflare Access 로그인(일회용 PIN)이 남긴 CF_Authorization 표를 팀 도메인의 공개 열쇠로 직접 검증해 이메일을 얻습니다.
// 2) createVerifyList: 가입 승인·계정 삭제 때 Cloudflare Zero Trust 이메일 목록에 넣고 뺍니다(API 토큰은 관리자가 [관리]에서 넣고 DPAPI로 잠가 둠).
// Electron 없이 시험할 수 있도록 fetch·seal·open을 받아 씁니다(src/services/emailVerify.test.ts).
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { writeKeyFile } = require('./pcKey.cjs');

const TIMEOUT_MS = 20_000;
const API = 'https://api.cloudflare.com/client/v4';
const b64url = (s) => Buffer.from(s, 'base64url');

/**
 * Access JWT 검증(RS256, 서명·발급자·AUD·유효 시각). 맞으면 소문자 이메일, 아니면 throw.
 * teamDomain: https://<팀>.cloudflareaccess.com · aud: 본인 확인용 Access 앱의 AUD 태그
 */
async function verifyAccessJwt(token, { teamDomain, aud, fetch, now = Date.now() }) {
  const bad = (why) => {
    throw new Error(`본인 확인 표가 올바르지 않습니다(${why}).`);
  };
  const parts = String(token ?? '').split('.');
  if (parts.length !== 3) bad('형식');
  let header, payload;
  try {
    header = JSON.parse(b64url(parts[0]).toString());
    payload = JSON.parse(b64url(parts[1]).toString());
  } catch {
    bad('형식');
  }
  if (header.alg !== 'RS256') bad('서명 방식');
  // 발급자는 표 안의 값이 아니라 설정한 팀 도메인으로만 믿습니다(다른 팀이 만든 표 거절).
  const team = teamDomain.replace(/\/+$/, '');
  const res = await fetch(`${team}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (res.status !== 200) throw new Error(`Cloudflare 공개 열쇠를 받지 못했습니다(${res.status}).`);
  const { keys = [] } = (await res.json()) ?? {};
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) bad('열쇠');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), crypto.createPublicKey({ key: jwk, format: 'jwk' }), b64url(parts[2]));
  if (!ok) bad('서명');
  if (payload.iss !== team) bad('발급자');
  if (!(Array.isArray(payload.aud) ? payload.aud : [payload.aud]).includes(aud)) bad('대상 앱');
  const sec = now / 1000;
  if (typeof payload.exp !== 'number' || payload.exp <= sec) bad('만료');
  if (typeof payload.nbf === 'number' && payload.nbf > sec + 60) bad('아직 쓸 수 없음');
  if (typeof payload.email !== 'string' || !payload.email) bad('이메일 없음'); // 서비스 토큰 표에는 이메일이 없음
  return payload.email.trim().toLowerCase();
}

/**
 * 확인 목록(Zero Trust 이메일 목록) 넣기·빼기. accountId·listId는 authConfig(비밀 아님), 토큰은 verify-list.bin(DPAPI).
 * 토큰 권한은 Zero Trust 편집이라 넓으므로 화면에는 절대 돌려주지 않습니다.
 */
function createVerifyList({ dir, seal, open, fetch, log = console, accountId = '', listId = '' }) {
  const file = path.join(dir, 'verify-list.bin');
  const ready = !!accountId && !!listId;
  const url = `${API}/accounts/${accountId}/gateway/lists/${listId}`;

  async function token() {
    const buf = await fs.readFile(file).catch(() => null);
    if (!buf) return '';
    return open(buf).catch(() => ''); // 다른 PC에서 옮겨 온 파일은 풀리지 않음 → 다시 입력
  }
  const call = (tok, method, suffix = '', body) =>
    fetch(url + suffix, {
      method,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }).catch(() => {
      throw new Error('Cloudflare에 연결하지 못했습니다. 인터넷 연결을 확인하세요.');
    });
  const has = async (tok, email) => {
    const res = await call(tok, 'GET', '/items?per_page=1000');
    if (res.status !== 200) return null;
    const j = await res.json().catch(() => null);
    return (j?.result ?? []).flat().some((x) => String(x?.value ?? '').toLowerCase() === email);
  };

  /** ready=이 앱에 목록 ID가 있음, configured=토큰을 넣었음 */
  async function status() {
    return { ready, configured: ready && !!(await token()) };
  }

  /** 토큰 저장: 목록을 실제로 읽어 보고 맞을 때만 저장합니다. */
  async function saveToken(text) {
    if (!ready) throw new Error('이 앱에는 확인 목록 설정(계정·목록 ID)이 없습니다.');
    const tok = String(text ?? '').trim();
    if (!tok) throw new Error('API 토큰을 넣으세요.');
    if ((await has(tok, '')) === null) throw new Error('토큰으로 확인 목록을 읽지 못했습니다. 권한(Zero Trust 편집)과 계정을 확인하세요.');
    await writeKeyFile(file, await seal(tok));
  }

  /**
   * 넣기(add)·빼기(remove). 목록 ID가 없는 앱이면 { skipped: true }, 토큰이 없거나 실패하면 throw.
   * 이미 들어 있는 이메일 넣기·없는 이메일 빼기는 성공으로 봅니다.
   */
  async function edit(op, email) {
    if (!ready) return { skipped: true };
    const tok = await token();
    if (!tok) throw new Error('확인 목록 API 토큰이 없습니다([관리] → [이메일 본인 확인 목록]).');
    const mail = String(email).trim().toLowerCase();
    const body = op === 'add' ? { append: [{ value: mail, description: '청지기장부' }] } : { remove: [mail] };
    const res = await call(tok, 'PATCH', '', body);
    log.info('verify-list', op, res.status);
    if (res.status === 200) return { ok: true };
    if ((await has(tok, mail)) === (op === 'add')) return { ok: true };
    throw new Error(res.status === 401 || res.status === 403 ? 'API 토큰이 거절되었습니다. 새 토큰을 넣으세요.' : `Cloudflare가 거절했습니다(코드 ${res.status}).`);
  }

  return { status, saveToken, edit };
}

module.exports = { verifyAccessJwt, createVerifyList };
