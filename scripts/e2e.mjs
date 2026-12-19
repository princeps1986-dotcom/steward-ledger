// 실제 앱 흐름 시험: 빌드된 앱(dist)을 임시 데이터 폴더로 띄워 사람이 하듯 화면을 눌러 봅니다.
// 사용: npm run build 후 `npm run e2e`. 실제 사용자 데이터(%APPDATA%\StewardLedger)는 건드리지 않습니다(STEWARD_TEST_APPDATA).
// 흐름: 비밀번호 만들기·로그인 → 무명 헌금 저장 → X로 닫기(종료 백업) → 다시 열어 로그인 → 한 건 더 저장 → 종료 백업으로 전체 복원 → 둘째 건이 사라졌는지 → 로그아웃(종료 백업) → X로 닫기.
// 예전 버전에서 옮기기: E2E_FROM=<예전 앱 폴더(빌드된 dist 포함)>를 주면, 먼저 예전 앱으로 같은 데이터 폴더에 헌금을 넣고 닫은 뒤
// 이 앱으로 열어 예전 저장소(IndexedDB)의 데이터가 새 저장소(암호화 SQLite)로 옮겨졌는지, 옮긴 뒤 백업이 생기고 예전 저장소가 지워졌는지 봅니다.
// Windows 기본 대화상자(저장 위치·인쇄)는 화면 조작으로 누를 수 없어 다루지 않습니다.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const electronPath = createRequire(import.meta.url)('electron');
const appData = mkdtempSync(join(tmpdir(), 'steward-e2e-'));
const backupDir = join(appData, 'backups');
mkdirSync(backupDir, { recursive: true });
const EMAIL = 'admin@smoke.test';
const PASSWORD = `Aa1!${randomBytes(9).toString('hex')}`; // 이 시험에서만 쓰고 출력하지 않습니다.
const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? '통과' : '실패'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(name);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 앱을 띄우고 화면에 붙습니다. 돌려준 객체로 화면 안에서 코드를 돌리고 키를 누릅니다. */
async function launch(entry = process.env.SMOKE_ENTRY || '.') {
  const port = 9400 + Math.floor(Math.random() * 500);
  const env = { ...process.env, STEWARD_TEST_APPDATA: appData, STEWARD_TEST_BACKUP_DIR: backupDir, STEWARD_DEFAULT_ADMIN: EMAIL };
  delete env.ELECTRON_RUN_AS_NODE; // 이 값이 있으면(빈 값이라도) Electron이 앱 대신 Node로 돕니다.
  const child = spawn(electronPath, [entry, `--remote-debugging-port=${port}`], { env, stdio: 'ignore' });
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    page = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((t) => t.type === 'page' && t.url.startsWith('app://')), () => null);
    if (!page) await sleep(500);
  }
  if (!page) throw new Error('앱 창을 찾지 못했습니다(30초).');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const pending = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) (pending.get(d.id)(d), pending.delete(d.id));
  };
  const send = (method, params) =>
    new Promise((res) => {
      const i = ++id;
      pending.set(i, res);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? JSON.stringify(r.result.exceptionDetails));
    return r.result?.result?.value;
  };
  // 화면 안에서 쓸 도우미: React가 알아채도록 값 넣기, 글자로 단추 찾기, 글자가 보일 때까지 기다리기
  const helpers = `window.__t = {
    set(el, v) { const p = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(p, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); },
    button(text) { return [...document.querySelectorAll('button')].find((b) => b.textContent.trim().includes(text) && !b.disabled); },
    click(text) { const b = this.button(text); if (!b) throw new Error('단추 없음: ' + text + ' / 화면: ' + document.body.innerText.slice(0, 300)); b.click(); return true; },
    async until(fn, ms = 15000) { const t = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('시간 초과 / 화면: ' + document.body.innerText.slice(0, 400)); await new Promise((r) => setTimeout(r, 100)); } },
    text(s) { return this.until(() => document.body.innerText.includes(s)); },
  }; true`;
  const run = async (body) => {
    await ev(helpers);
    return ev(`(async () => { const t = window.__t; ${body} })()`);
  };
  const key = async (k, code, modifiers = 0) => {
    for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: k === 'Enter' ? 13 : 0, modifiers });
  };
  /** X 단추처럼 창을 닫습니다(닫기 처리·종료 백업을 거침). 화면의 window.close()는 그 처리를 건너뜁니다. */
  const closeLikeX = async () => {
    ws.close();
    const ps = `(Get-Process -Id ${child.pid}).CloseMainWindow() | Out-Null`;
    spawnSync('powershell', ['-NoProfile', '-Command', ps]);
    const exited = await new Promise((r) => {
      if (child.exitCode !== null) return r(true);
      const timer = setTimeout(() => r(false), 60000);
      child.once('exit', () => (clearTimeout(timer), r(true)));
    });
    return exited;
  };
  const kill = () => {
    if (child.exitCode !== null) return;
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else child.kill();
  };
  await sleep(2500); // 첫 화면과 저장소 열기 대기
  return { run, key, closeLikeX, kill };
}

/** 로그인 화면에서 이메일 → (처음이면 비밀번호 만들기) → 로그인까지 */
async function login(app, first) {
  await app.run(`await t.until(() => document.getElementById('login-email')); t.set(document.getElementById('login-email'), ${JSON.stringify(EMAIL)}); document.querySelector('form button[type=submit]').click(); return true;`);
  if (first) {
    await app.run(`await t.until(() => document.querySelectorAll('input[type=password]').length >= 2); for (const el of document.querySelectorAll('input[type=password]')) t.set(el, ${JSON.stringify(PASSWORD)}); await t.until(() => !document.querySelector('form button[type=submit]').disabled); document.querySelector('form button[type=submit]').click(); await t.text('비밀번호를 만들었습니다'); t.click('로그인하러 가기'); return true;`);
  }
  const body = await app.run(`await t.until(() => document.querySelector('input[type=password]') || !document.getElementById('login-email')); const pw = document.querySelector('input[type=password]'); if (pw) { t.set(pw, ${JSON.stringify(PASSWORD)}); await t.until(() => !document.querySelector('form button[type=submit]').disabled); document.querySelector('form button[type=submit]').click(); } await t.until(() => t.button('로그아웃') && t.button('무명/방문자'), 30000); return document.body.innerText.slice(0, 300);`);
  return body;
}

/** 보고서 → 전체 입력 내역 화면의 글자 */
async function listReport(app) {
  return app.run(`t.click('보고서'); await t.until(() => t.button('전체 입력 내역')); t.click('전체 입력 내역'); await new Promise((r) => setTimeout(r, 1500)); return document.body.innerText;`);
}

/** 헌금 입력 화면에서 무명 헌금 한 건을 저장하고, 최근 입력에 보이는지 */
async function saveAnonymous(app, name, amount) {
  await app.run(`t.click('헌금 입력'); await t.until(() => document.querySelector('[aria-label="무명/방문자 표기명"]') || t.button('무명/방문자')); if (!document.querySelector('[aria-label="무명/방문자 표기명"]')) t.click('무명/방문자'); const n = await t.until(() => document.querySelector('[aria-label="무명/방문자 표기명"]')); t.set(n, ${JSON.stringify(name)}); const a = document.querySelector('input[placeholder="0"]'); a.focus(); t.set(a, ${JSON.stringify(String(amount))}); return true;`);
  await app.key('Enter', 'Enter', 2); // Ctrl+Enter = 저장
  return app.run(`return await t.until(() => document.body.innerText.includes(${JSON.stringify(name)} + ' ') && document.body.innerText.includes('저장') ? document.body.innerText : '', 10000).then(() => true, () => false);`);
}

const backups = () => readdirSync(backupDir).filter((n) => /^backup_.*\.slbk$/.test(n));
const legacyDbs = (app) => app.run(`return (await indexedDB.databases()).map((d) => d.name).join(',');`);

let app;
try {
  const from = process.env.E2E_FROM;
  if (from) {
    app = await launch(from);
    check('예전 버전: 비밀번호 만들고 로그인', (await login(app, true)).includes('헌금 입력'));
    check('예전 버전: 무명#0 20,000원 저장', await saveAnonymous(app, '무명#0', 20000));
    check('예전 버전: X로 닫으면 앱이 끝남', await app.closeLikeX());
    check('예전 버전: 예전 저장소(IndexedDB)가 있고 새 저장소 파일은 없음', existsSync(join(appData, 'StewardLedger', 'IndexedDB')) && !existsSync(join(appData, 'StewardLedger', 'ledger.db')));
    const beforeMigrate = backups();
    await sleep(1100);
    app = await launch();
    check('새 버전: 예전 비밀번호로 로그인', (await login(app, false)).includes('헌금 입력'));
    check('새 버전: 예전 헌금(무명#0)이 보고서에 보임', (await listReport(app)).includes('무명#0'));
    const dbFile = join(appData, 'StewardLedger', 'ledger.db');
    const head = existsSync(dbFile) ? readFileSync(dbFile).subarray(0, 16).toString('latin1') : '';
    check('새 버전: 저장소 파일이 생기고 암호화되어 있음(평문 SQLite 머리 없음)', !!head && !head.startsWith('SQLite format 3'));
    check('새 버전: 옮긴 뒤 안전 백업이 생김', backups().some((n) => !beforeMigrate.includes(n)));
    check('새 버전: 예전 저장소가 지워짐', !(await legacyDbs(app)).includes('church-offering-ledger'), await legacyDbs(app));
    check('새 버전: X로 닫으면 앱이 끝남', await app.closeLikeX());
  }
  app = await launch();
  const home = await login(app, !from);
  check(from ? '다시 열어 로그인' : '처음 실행: 비밀번호 만들고 로그인', home.includes('헌금 입력'), home.replace(/\s+/g, ' ').slice(0, 120));
  check('헌금 저장: 무명 50,000원이 최근 입력에 보임', await saveAnonymous(app, '무명#1', 50000));
  const before = readdirSync(backupDir).filter((n) => /^backup_.*\.slbk$/.test(n));
  check('X로 닫으면 앱이 끝남', await app.closeLikeX());
  const closeBackups = readdirSync(backupDir).filter((n) => /^backup_.*\.slbk$/.test(n) && !before.includes(n));
  check('닫을 때 종료 백업 파일이 생김', closeBackups.length === 1, closeBackups.join(','));

  app = await launch();
  const again = await login(app, false);
  check('다시 열어 로그인', again.includes('헌금 입력'));
  check('다시 연 뒤에도 첫 헌금이 보고서에 남아 있음', (await listReport(app)).includes('무명#1'));
  check('둘째 헌금 저장: 무명#2 30,000원', await saveAnonymous(app, '무명#2', 30000));
  // 설정 → [백업 파일 복원] → 최신 종료 백업으로 [전체 복원] → 확인 창 [전체 복원]
  const restored = await app.run(`
    t.click('설정');
    await t.text('백업 파일 복원'); t.click('백업 파일 복원');
    await t.text('복원 방법을 선택하세요');
    await t.until(() => t.button('전체 복원'));
    t.click('전체 복원');
    await t.text('전체 복원할까요?');
    await t.until(() => [...document.querySelectorAll('[role=dialog] button')].some((b) => b.textContent.trim() === '전체 복원' && !b.disabled));
    [...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === '전체 복원').click();
    await t.until(() => !document.body.innerText.includes('전체 복원할까요?') && !document.body.innerText.includes('백업을 복원하고 있습니다'), 60000);
    return document.body.innerText;
  `);
  check('종료 백업으로 전체 복원이 끝남', !/실패|오류/.test(restored), restored.replace(/\s+/g, ' ').slice(0, 160));
  const recent = await app.run(`t.click('헌금 입력'); await t.until(() => t.button('무명/방문자')); return document.body.innerText;`);
  check('복원 뒤: 최근 입력 목록이 비워짐(복원 전 저장한 줄이 남지 않음)', recent.includes('아직 저장한 내역이 없습니다'));
  const after = await listReport(app);
  check('복원 뒤: 백업 때의 헌금(무명#1)은 있고, 백업 뒤 넣은 헌금(무명#2)은 없음', after.includes('무명#1') && !after.includes('무명#2'), after.includes('무명#2') ? '무명#2가 남음' : '');
  // 로그아웃한 뒤 닫아도 그날 입력이 백업에 남아야 합니다(로그아웃 직전에 종료 백업).
  check('셋째 헌금 저장: 무명#3 10,000원', await saveAnonymous(app, '무명#3', 10000));
  const beforeLogout = readdirSync(backupDir).filter((n) => /^backup_.*\.slbk$/.test(n));
  await sleep(1100); // 백업 파일 이름이 초 단위라 앞 파일과 겹치지 않게
  const signedOut = await app.run(`t.click('로그아웃'); await t.until(() => document.getElementById('login-email'), 60000); return document.body.innerText;`);
  const logoutBackups = readdirSync(backupDir).filter((n) => /^backup_.*\.slbk$/.test(n) && !beforeLogout.includes(n));
  check('로그아웃하면 종료 백업 파일이 생기고 로그인 화면으로 감', logoutBackups.length === 1 && !signedOut.includes('실패'), logoutBackups.join(','));
  check('로그아웃 뒤 X로 닫으면 앱이 끝남', await app.closeLikeX());
  app = null;
} catch (e) {
  check('시험 진행', false, e.message);
} finally {
  app?.kill();
  await sleep(800);
  rmSync(appData, { recursive: true, force: true });
}
console.log(failures.length ? `\n실패 ${failures.length}건` : '\n모두 통과');
process.exit(failures.length ? 1 : 0);
