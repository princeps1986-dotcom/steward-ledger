// Electron 스모크 시험: 빌드된 앱(dist)을 임시 데이터 폴더로 실제로 띄워, 시작·저장소·보안 설정·IPC가 동작하는지 확인합니다.
// 사용: npm run build 후 `npm run smoke`. 개발 실행은 실제 사용자 데이터(%APPDATA%\StewardLedger) 대신 임시 폴더를 씁니다(STEWARD_TEST_APPDATA).
// SMOKE_EXE(포장된 앱)는 디버깅 포트로 붙을 수 없으므로 다른 검사는 하지 않습니다.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const electronPath = createRequire(import.meta.url)('electron');
const PORT = 9400 + Math.floor(Math.random() * 500);
const appData = mkdtempSync(join(tmpdir(), 'steward-smoke-'));
// SMOKE_EXE=설치 전 묶음(release\win-unpacked\StewardLedger.exe)을 주면 포장된 앱이 원격 디버깅 옵션을 거절하고 바로 끝나는지만 봅니다.
const exe = process.env.SMOKE_EXE;
// SMOKE_ENTRY=dist-electron/main.cjs를 주면 설치 파일에 들어갈 묶은 main으로 같은 검사를 합니다(npm run bundle:electron 뒤).
const backupDir = join(appData, 'backups');
// 지난번에 쓰다 끊긴 임시 파일: 앱이 시작할 때 지워야 합니다.
const STALE_TMP = 'autosave_20200101_000000.slbk.tmp';
if (!exe) {
  mkdirSync(backupDir, { recursive: true });
  writeFileSync(join(backupDir, STALE_TMP), 'x');
}
const child = spawn(exe || electronPath, exe ? [`--remote-debugging-port=${PORT}`] : [process.env.SMOKE_ENTRY || '.', `--remote-debugging-port=${PORT}`], { env: { ...process.env, STEWARD_TEST_APPDATA: appData, STEWARD_TEST_BACKUP_DIR: backupDir, STEWARD_DEFAULT_ADMIN: 'admin@smoke.test' }, stdio: 'ignore' });
const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? '통과' : '실패'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(name);
};

async function waitForPage() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = list.find((t) => t.type === 'page' && t.url.startsWith('app://'));
      if (page) return page;
    } catch {
      /* 아직 시작 중 */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('앱 창을 찾지 못했습니다(30초).');
}

// 포장된 앱은 원격 디버깅 옵션을 받으면 곧바로 끝나야 합니다(electron/main.cjs). 그래서 포장 앱 시험은 이것만 확인합니다.
async function checkPackagedRefusesDebugging() {
  const exited = await new Promise((r) => {
    if (child.exitCode !== null) return r(true);
    const t = setTimeout(() => r(false), 15000);
    child.once('exit', () => (clearTimeout(t), r(true)));
  });
  const portOpen = await fetch(`http://127.0.0.1:${PORT}/json`).then(() => true, () => false);
  check('보안: 포장 앱은 원격 디버깅 옵션을 받으면 바로 종료됨', exited && !portOpen, `종료 ${exited}, 포트 열림 ${portOpen}`);
}

// 개발 실행(임시 데이터 폴더)에서만 돕니다. 로그인·계정·백업 쓰기를 시험해도 사용자 데이터가 바뀌지 않습니다.
async function runChecks() {
  const page = await waitForPage();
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
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails));
    return r.result?.result?.value;
  };
  await new Promise((r) => setTimeout(r, 2500)); // 첫 화면과 저장소 열기 대기

  check('앱이 app:// 로 뜸', page.url.startsWith('app://local/'), page.url);
  check('첫 화면에 로그인 화면이 그려짐', (await ev('document.querySelector("h1")?.textContent + "|" + document.body.innerText.includes("청지기")')) === '로그인|true');
  check('보안: 렌더러에서 Node 접근 불가', (await ev('typeof require + "," + typeof process')) === 'undefined,undefined');
  check('보안: 최소 API만 노출', (await ev('typeof window.desktop?.backupBegin')) === 'function');
  const csp = await ev('fetch(location.href).then(r => r.headers.get("content-security-policy"))');
  check('보안: CSP 헤더가 있음', typeof csp === 'string' && csp.includes("default-src 'self'"));
  // 위치를 실제로 요청하면 Chromium이 답을 주지 않을 때가 있어(시간 초과로 들쭉날쭉), 권한 상태(setPermissionCheckHandler)를 봅니다.
  const perm = await ev('navigator.permissions.query({ name: "geolocation" }).then((p) => p.state)');
  check('보안: 위치 권한이 거부됨', perm === 'denied', perm);
  check('저장소: 영구 저장소 권한이 허용됨', (await ev('navigator.storage.persisted()')) === true);
  check('보안: 오른쪽 버튼 메뉴가 막힘', (await ev('(() => { const e = new MouseEvent("contextmenu", { bubbles: true, cancelable: true }); document.body.dispatchEvent(e); return e.defaultPrevented; })()')) === true);
  // 장부 저장소(암호화 SQLite)는 로그인한 뒤에만 열리고, 로그인 전에는 저장소 IPC가 모두 거절된다.
  const ledgerCalls = await ev('Promise.all([window.desktop.ledgerOpen(), window.desktop.ledgerCall("getItems", [["members"]]), window.desktop.ledgerCall("commit", [[{ key: "members", value: [] }], {}, "admin"]), window.desktop.ledgerStartOver()])');
  check('저장소 IPC: 로그인 없이는 열기·읽기·쓰기·새로 시작 모두 거절', ledgerCalls.every((r) => r?.error === '로그인이 필요합니다.' && !('value' in r)), JSON.stringify(ledgerCalls));
  // 로그인 전: 화면에는 계정(이메일·역할)만 오가고 비밀번호·해시는 없다. 등록 안 된 이메일은 로그인이 거절되고 [가입하기] 상태로 보인다.
  check('로그인 IPC: 로그인 전 상태', JSON.stringify(await ev('window.desktop.authStatus()')) === '{"email":null,"role":null,"locked":false,"hasPin":false,"isDefaultAdmin":false}');
  const loginResult = await ev('window.desktop.authLogin({ email: "nobody@x.co", password: "Abcd1234!" })');
  check('로그인 IPC: 등록 안 된 이메일은 거절', loginResult?.error === '등록되지 않은 이메일입니다.', JSON.stringify(loginResult));
  const looked = await ev('Promise.all([window.desktop.authLookup("nobody@x.co"), window.desktop.authLookup("admin@smoke.test")])');
  // 설치한 앱(SMOKE_EXE)은 환경변수 대신 authConfig의 기본 관리자를 쓰므로 둘째 확인은 개발 실행에서만 합니다.
  check('로그인 IPC: 처음 쓰는 PC에서는 기본 관리자만 비밀번호 만들기', looked[0]?.state === 'unknown' && (exe || looked[1]?.state === 'noPassword'), JSON.stringify(looked));
  // 로그인하지 않은 상태에서는 PIN 만들기·확인 모두 거절한다.
  const pinSet = await ev('window.desktop.authSetPin("123456")');
  check('로그인 IPC: 로그인 없이는 PIN을 만들 수 없음', pinSet?.error === '로그인이 필요합니다.', JSON.stringify(pinSet));
  const pinCheck = await ev('window.desktop.authVerifyPin("123456")');
  check('로그인 IPC: 로그인 없이는 PIN 확인도 거절', pinCheck?.error === '로그인이 필요합니다.', JSON.stringify(pinCheck));
  // 데이터 열쇠는 로그인한 사람에게만 넘긴다(로그인 전에 열쇠를 요청해도 거절).
  const keyAsk = await ev('window.desktop.dataKey()');
  check('열쇠 IPC: 로그인 없이는 데이터 열쇠를 주지 않음', keyAsk?.error === '로그인이 필요합니다.' && !('key' in keyAsk), JSON.stringify(keyAsk));
  // 계정·역할 관리는 로그인한 관리자만(로그인 없이는 목록·등록·역할 변경 모두 거절).
  const userCalls = await ev('Promise.all([window.desktop.usersList(), window.desktop.usersApprove("x@y.co", "admin"), window.desktop.usersRemove("x@y.co"), window.desktop.usersResetPassword("x@y.co"), window.desktop.usersSetRole("x@y.co", "viewer"), window.desktop.usersSetDisabled("x@y.co", true), window.desktop.usersLog()])');
  check('계정 관리 IPC: 로그인 없이는 모두 거절', userCalls.every((r) => r?.error === '로그인이 필요합니다.'), JSON.stringify(userCalls));
  const stale = await ev('window.desktop.backupWrite(999, "x").then(() => "통과됨", (e) => "거부")');
  check('백업 IPC: 모르는 세션의 쓰기는 거부', stale === '거부', stale);
  const peek = await ev('window.desktop.openBackupReader("auto:backup_20200101_000000.slbk").then(() => "통과됨", (e) => e.message)');
  check('백업 IPC: 로그인 없이는 백업 내용을 읽을 수 없음', peek.includes('권한이 없습니다'), peek);
  check('백업: 쓰다 끊긴 임시 파일은 앱 시작 때 지워짐', !existsSync(join(backupDir, STALE_TMP)));
  const earlyBackup = await ev(`window.desktop.backupBegin({ kind: 'close' }).then(() => "통과됨", (e) => e.message)`);
  check('백업 IPC: 로그인 없이는 종료·주기 백업도 시작할 수 없음', earlyBackup.includes('권한이 없습니다'), earlyBackup);
  // 아래 백업 시험은 기본 관리자로 로그인해서 합니다(처음 쓰는 PC라 본인 확인 없이 비밀번호를 만듦). 비밀번호는 출력하지 않습니다.
  const smokePw = `Aa1!${randomBytes(9).toString('hex')}`;
  const signedIn = await ev(`(async () => { const f = { email: 'admin@smoke.test', password: ${JSON.stringify(smokePw)} }; const c = await window.desktop.authCreatePassword(f); if (c.error) return 'create: ' + c.error; const l = await window.desktop.authLogin(f); return l.error ? 'login: ' + l.error : l.role; })()`);
  check('로그인 IPC: 기본 관리자가 비밀번호를 만들고 로그인', signedIn === 'admin', String(signedIn));
  // 포장하지 않은 실행에서는 백업 폴더를 임시 폴더로 바꿀 수 있어, 백업 쓰기·검증·이름 바꾸기·보관 정리를 끝까지 시험합니다.
  const written = await ev(`(async () => { const id = await window.desktop.backupBegin({ kind: 'periodic', dir: 'C:/Windows/Temp/evil' }); await window.desktop.backupWrite(id, JSON.stringify({ ndjson: 3 }) + String.fromCharCode(10)); await window.desktop.backupWrite(id, JSON.stringify({ t: 'members', data: [] }) + String.fromCharCode(10)); return await window.desktop.backupEnd(id); })()`);
  check('백업 IPC: 주기 백업 파일이 검증을 거쳐 저장됨', typeof written === 'string' && /autosave_\d{8}_\d{6}\.slbk$/.test(written) && existsSync(written), String(written));
  check('보안: 임의 폴더를 보내도 허용된 폴더에만 씀', String(written).startsWith(backupDir), String(written));
  check('백업 IPC: 임시 파일이 남지 않음', readdirSync(backupDir).every((n) => !n.endsWith('.tmp')));
  // 종료 백업(kind close)도 같은 PC 키로 잠기고, [전체 복원]이 쓰는 최신 종료 백업을 같은 키로 검증·인식하는지 봅니다.
  const closed = await ev(`(async () => { const id = await window.desktop.backupBegin({ kind: 'close' }); await window.desktop.backupWrite(id, JSON.stringify({ ndjson: 3 }) + String.fromCharCode(10)); await window.desktop.backupWrite(id, JSON.stringify({ t: 'members', data: [] }) + String.fromCharCode(10)); return await window.desktop.backupEnd(id); })()`);
  check('백업 IPC: 종료 백업 파일이 저장됨', typeof closed === 'string' && /backup_\d{8}_\d{6}\.slbk$/.test(closed) && existsSync(closed), String(closed));
  // 주기 백업이 마무리(검증·정리)하는 사이 종료 백업이 시작돼도, 주기 백업의 정리가 종료 백업의 임시 파일을 지우지 않아야 합니다.
  const overlap = await ev(`(async () => {
    const line = (o) => JSON.stringify(o) + String.fromCharCode(10);
    const d = window.desktop;
    const a = await d.backupBegin({ kind: 'periodic' });
    await d.backupWrite(a, line({ ndjson: 3 }));
    await d.backupWrite(a, line({ t: 'members', data: [] }));
    const endA = d.backupEnd(a);
    const b = await d.backupBegin({ kind: 'close' });
    await d.backupWrite(b, line({ ndjson: 3 }));
    await endA;
    await d.backupWrite(b, line({ t: 'members', data: [] }));
    return d.backupEnd(b).then((f) => f, (e) => '오류: ' + e.message);
  })()`);
  check('백업: 마무리 중인 백업 뒤에 시작한 종료 백업도 저장됨', typeof overlap === 'string' && /backup_\d{8}_\d{6}\.slbk$/.test(overlap) && existsSync(overlap), String(overlap));
  const keyDir = join(appData, 'StewardLedger');
  check('PC 키: 키 파일이 만들어지고 임시 파일은 남지 않음', existsSync(join(keyDir, 'backup-key.bin')) && readdirSync(keyDir).every((n) => !/^backup-key\.bin\.tmp$/.test(n)), readdirSync(keyDir).filter((n) => n.startsWith('backup-key')).join(','));
  const latest = await ev('window.desktop.listAutoBackups().then((l) => l[0])');
  check('PC 키: 최신 종료 백업이 [전체 복원] 대상으로 잡힘', /^backup_/.test(latest?.name ?? '') && latest.path === `auto:${latest.name}`, JSON.stringify(latest));
  check('PC 키: 같은 키로 검증됨(체크섬 통과)', (await ev(`window.desktop.verifyBackupFile(${JSON.stringify(latest?.path)})`)) === '');
  check('PC 키: 이 PC의 키로 잠긴 백업으로 인식됨', JSON.stringify(await ev(`window.desktop.inspectBackupFile(${JSON.stringify(latest?.path)})`)) === '{"kind":"pc"}');

  await ev('window.desktop.authLogout()');
  // 기부금영수증 성도별 PDF: 로그인 없이는 저장 위치도 알려 주지 않고 쓰지도 않습니다(관리자·재정담당만).
  const receiptCalls = await ev('Promise.all([window.desktop.receiptBaseInfo(), window.desktop.receiptSavePdfTo("documents", "2026_기부금_영수증", "a", "a.pdf")])');
  check('영수증 IPC: 로그인 없이는 저장 위치 안내·PDF 저장 모두 거절', receiptCalls.every((r) => r?.error?.includes('권한이 없습니다')), JSON.stringify(receiptCalls));
  // 영수증 인쇄 모양: 앱의 실제 CSS(index.css의 .receipt-sheet, 이어 그리면 새 쪽)를 인쇄 매체로 흉내 내 확인합니다.
  // 디버깅 연결에서는 PDF를 만들 수 없어(Page.printToPDF 없음) 쪽 수 대신 크기·쪽 나눔·앱 화면 숨김을 봅니다.
  await ev(`(() => {
    for (let i = 0; i < 3; i++) {
      const d = document.createElement('div');
      d.className = 'receipt-print smoke-receipt';
      const sheet = document.createElement('div');
      sheet.className = 'receipt-sheet';
      sheet.textContent = '기 부 금 영 수 증';
      d.append(sheet);
      document.body.append(d);
    }
    return true;
  })()`);
  await send('Emulation.setEmulatedMedia', { media: 'print' });
  const look = await ev(`(() => {
    const s = [...document.querySelectorAll('.receipt-print.smoke-receipt')];
    const css = (e) => getComputedStyle(e);
    return { shown: s.every((e) => css(e).display === 'block'), heights: s.map((e) => Math.round(e.firstChild.getBoundingClientRect().height)), breaks: s.map((e) => css(e).breakBefore), pages: s.map((e) => css(e).page), app: css(document.getElementById('root')).display };
  })()`);
  // 영수증을 치우면 보고서 인쇄처럼 앱 화면이 다시 인쇄되어야 합니다.
  const appAfter = await ev(`(document.querySelectorAll('.smoke-receipt').forEach((e) => e.remove()), getComputedStyle(document.getElementById('root')).display)`);
  await send('Emulation.setEmulatedMedia', { media: '' });
  // A4 세로 297mm ≈ 1122px(96dpi). 한 장은 그보다 작아야 한 쪽에 들어가고, 둘째 장부터 새 쪽에서 시작해야 합니다.
  check(
    '영수증 인쇄: 한 장이 A4 한 쪽 안, 이어 그린 장은 새 쪽, 앱 화면은 숨김',
    look.shown && look.heights.every((h) => h > 1000 && h <= 1122) && look.breaks[0] !== 'page' && look.breaks.slice(1).every((b) => b === 'page') && look.pages.every((n) => n === 'receipt') && look.app === 'none' && appAfter !== 'none',
    JSON.stringify({ ...look, appAfter }),
  );
  // 최소화해도 화면을 그려야 영수증 일괄 저장이 멈추지 않습니다(main.cjs의 backgroundThrottling: false). CDP로는 최소화할 수 없어 Windows 함수로 합니다.
  if (process.platform === 'win32') {
    const ps = `$w = Add-Type -PassThru -Name W -Namespace S -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int c); [DllImport("user32.dll")] public static extern bool IsIconic(System.IntPtr h);'; $h = (Get-Process -Id ${child.pid}).MainWindowHandle; [void]$w::ShowWindow($h, 6); Start-Sleep -Milliseconds 800; $w::IsIconic($h)`;
    const minimized = spawnSync('powershell', ['-NoProfile', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], { encoding: 'utf8' }).stdout.trim();
    const drawn = await ev('new Promise((ok) => { setTimeout(() => ok(false), 4000); requestAnimationFrame(() => requestAnimationFrame(() => ok(true))); })');
    check('최소화한 창도 화면을 계속 그림', minimized === 'True' && drawn === true, `최소화 ${minimized}, 그림 ${drawn}`);
  }
  ws.close();
}

try {
  if (exe) await checkPackagedRefusesDebugging(); // 나머지 검사는 디버깅 포트가 있어야 하므로 포장 앱에서는 이것만
  else await runChecks();
} catch (e) {
  check('스모크 시험 진행', false, e.message);
} finally {
  // 보조 프로세스까지 모두 끝냅니다(남으면 다음 시험·종료를 막음).
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else child.kill();
  await new Promise((r) => setTimeout(r, 800));
  rmSync(appData, { recursive: true, force: true });
}
console.log(failures.length ? `\n실패 ${failures.length}건` : '\n모두 통과');
process.exit(failures.length ? 1 : 0);
