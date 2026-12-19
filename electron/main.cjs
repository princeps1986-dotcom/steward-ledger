// Electron main 프로세스 (Windows 전용 데스크톱 셸)
// - 단일 인스턴스 잠금
// - app:// 커스텀 프로토콜로 dist 서빙 + CSP 헤더 강제
// - 종료 시 자동 백업 (렌더러에 백업 내용 요청 → 파일 기록 → 최근 10개+달마다 1개 보관, electron/backupIpc.cjs)
// - 외부 탐색·새 창은 모두 차단(메일·웹 링크도 열지 않음)
process.env.TZ = 'Asia/Seoul'; // 날짜·시각은 PC 설정과 상관없이 서울 기준(화면 프로세스도 상속)
const { app, BrowserWindow, Menu, protocol, net, ipcMain, dialog, shell, session, safeStorage, powerMonitor } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { resolveUserDataDir } = require('./dataPaths.cjs');
const { createAuth } = require('./auth.cjs');
const { createGuards, createReloadGuard, isTrustedSender } = require('./guards.cjs');
const authConfig = require('./authConfig.cjs');
const { createUserStore, mailOf } = require('./userStore.cjs');
const { createDataKeyStore } = require('./dataKey.cjs');
const { createLedgerDb } = require('./ledgerDb.cjs');
const { createCloudStore } = require('./cloudUpload.cjs');
const { verifyAccessJwt, createVerifyList, createVerifiedEmails } = require('./emailVerify.cjs');
const { parseRestoreLog } = require('./restoreLog.cjs');
const { registerBackupIpc } = require('./backupIpc.cjs');
const { isOnOneDrive, receiptFilePath, writeNewFile, PDF_NAME } = require('./receiptFiles.cjs');

// 설치한 앱은 환경변수로 다른 주소를 열지 않습니다(그 페이지가 백업 읽기 기능을 쓰지 못하게).
const DEV_URL = (!app.isPackaged && process.env.ELECTRON_DEV_URL) || null;
const DIST = path.join(__dirname, '..', 'dist');
// 앱 화면의 주소(방식+호스트). 이 주소의 맨 위 화면만 IPC를 쓸 수 있고 창도 이 주소 밖으로 이동하지 못합니다.
const APP_ORIGIN = DEV_URL ? new URL(DEV_URL).origin : 'app://local';
// 이번 실행 중 앱이 저장한 PDF 파일 경로. 렌더러가 임의 경로를 열지 못하도록 이 목록에 있는 파일만 열어 줍니다.
const savedFiles = new Set();
const NOT_ALLOWED = '이 작업을 할 권한이 없습니다.';
const BACKUP_TIMEOUT_MS = 300000; // 종료 시 자동 백업을 기다리는 최대 시간(5분)
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  // Radix(react-remove-scroll)가 <style>을 주입하고, 가상 스크롤·인쇄용 제한적 인라인 스타일을 허용합니다.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

// 데이터 폴더는 영문 경로(%APPDATA%\StewardLedger)입니다. 이전 버전의 한글 폴더(교회헌금회계)는 처음 한 번 옮겨 기존 데이터를 이어 씁니다.
// 단일 인스턴스 잠금도 userData 기준이므로 잠금보다 먼저 지정해야 합니다.
// Windows의 appData는 APPDATA 환경변수를 따르지 않으므로, 시험(개발 실행)은 STEWARD_TEST_APPDATA로 실제 데이터 폴더를 피합니다.
app.setPath('userData', resolveUserDataDir((!app.isPackaged && process.env.STEWARD_TEST_APPDATA) || app.getPath('appData')));

// 현장 장애 진단용 로그(%APPDATA%\StewardLedger\logs). 외부로 전송하지 않으며, 교인 정보가 섞이지 않도록 오류 메시지만 남깁니다.
// initialize()는 부르지 않습니다: 화면에 window.__electronLog를 노출하는 preload를 끼워 넣기 때문(로그는 main에서만 씀).
const log = require('electron-log/main');
log.transports.file.maxSize = 1024 * 1024;
// 처리 안 된 예외는 로그를 남기고 Electron 기본처럼 오류 창을 띄웁니다(조용히 묻히지 않게). Promise 거부는 Electron 기본(경고만)처럼 로그만 남깁니다.
log.errorHandler.startCatching();

protocol.registerSchemesAsPrivileged([
  // codeCache: 사용자 정의 프로토콜은 기본으로 V8 코드 캐시가 꺼져 있어, 켜면 두 번째 실행부터 화면 코드를 다시 해석하지 않습니다.
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } },
]);

// 설치한 앱은 원격 디버깅으로 띄우지 않습니다. 붙으면 화면의 역할 제한을 건너뛰고 데이터 열쇠를 꺼낼 수 있는데, 이 Chromium 옵션은 fuse로 끌 수 없습니다.
// 창을 만들기 전에 곧바로 끝내 디버거가 붙을 화면이 생기지 않게 합니다(app.quit는 종료 처리를 기다림).
if (app.isPackaged && ['remote-debugging-port', 'remote-debugging-pipe'].some((s) => app.commandLine.hasSwitch(s))) {
  app.exit(1);
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let mainWindow = null;
  // 모든 IPC 처리기는 앱 창의 맨 위 화면이 보낸 요청만 받습니다(electron/guards.cjs의 isTrustedSender).
  const handle = (channel, fn) =>
    ipcMain.handle(channel, (event, ...args) => {
      if (!isTrustedSender(event, mainWindow && mainWindow.webContents, APP_ORIGIN)) throw new Error(NOT_ALLOWED);
      return fn(event, ...args);
    });

  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  function stamp(d = new Date()) {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }

  // 백업 처리기·종료 백업(electron/backupIpc.cjs). roleIs는 아래에서 만들어지므로 부를 때 찾습니다.
  const { runAutoBackup } = registerBackupIpc({
    app, ipcMain, dialog, BrowserWindow, safeStorage, log, handle, stamp,
    roleIs: (...roles) => roleIs(...roles),
    notAllowed: NOT_ALLOWED,
    timeoutMs: BACKUP_TIMEOUT_MS,
  });

  function createWindow() {
    const win = new BrowserWindow({
      width: 1400,
      height: 900,
      minWidth: 1024,
      minHeight: 700,
      title: '청지기 장부',
      autoHideMenuBar: true,
      // 화면이 그려지기 전 흰 창이 번쩍이지 않게 앱 바탕색(src/index.css --app-bg 기본값)으로 띄웁니다.
      backgroundColor: '#f3f5f9',
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        // 최소화해도 화면을 계속 그립니다. 안 그리면 영수증 일괄 저장이 한 장을 그리기를 기다리다 멈춥니다(useBulkReceipt의 painted).
        backgroundThrottling: false,
        // 설치한 앱에서는 개발자 도구(F12·Ctrl+Shift+I 등)를 열 수 없게 해 저장소 열람·조작을 막습니다. 개발 실행에서만 열림.
        devTools: !app.isPackaged,
      },
    });

    // 외부 탐색·새 창 모두 차단(앱 주소만 허용)
    win.webContents.on('will-navigate', (e, url) => {
      // 앞부분 비교(startsWith)는 app://local.x 같은 주소도 통과시키므로 방식+호스트를 정확히 비교합니다(app:의 URL.origin은 'null'이라 쓰지 않음).
      let target = '';
      try {
        const u = new URL(url);
        target = `${u.protocol}//${u.host}`;
      } catch {
        /* 해석할 수 없는 주소는 막음 */
      }
      if (target === APP_ORIGIN) return;
      e.preventDefault();
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

    // 화면(렌더러)이 죽거나 응답이 없어도 데이터는 저장소 파일(ledger.db)에 있으므로, 다시 불러오면 이어서 쓸 수 있습니다.
    let reloads = [];
    win.webContents.on('render-process-gone', (_e, details) => {
      if (details.reason === 'clean-exit') return;
      log.error('render-process-gone', details.reason, details.exitCode);
      const now = Date.now();
      reloads = reloads.filter((t) => now - t < 60000);
      if (reloads.length >= 3) {
        void dialog.showMessageBox(win, { type: 'error', message: '화면이 반복해서 멈춥니다.', detail: '데이터는 안전합니다. 앱을 닫았다가 다시 실행해 주세요.' });
        return;
      }
      reloads.push(now);
      if (!win.isDestroyed()) win.webContents.reload();
    });
    win.on('unresponsive', () => {
      void dialog
        .showMessageBox(win, { type: 'warning', buttons: ['기다리기', '다시 불러오기'], defaultId: 0, message: '앱이 응답하지 않습니다.', detail: '큰 보고서를 계산하는 중일 수 있습니다. 데이터는 안전합니다.' })
        .then((r) => {
          if (r.response === 1 && !win.isDestroyed()) win.webContents.reload();
        });
    });

    let backupFinished = false;
    // Windows가 종료·로그오프 중이면 사용자 확인 없이 닫혀야 하므로 백업을 기다리며 종료를 막지 않습니다.
    win.on('session-end', () => {
      backupFinished = true;
    });
    let backingUp = false;
    win.on('close', (e) => {
      if (backupFinished) return;
      e.preventDefault();
      if (backingUp) return; // 이미 백업을 기다리는 중(닫기를 여러 번 눌러도 한 번만)
      backingUp = true;
      void runAutoBackup(win).then((ok) => {
        backingUp = false;
        if (!ok || win.isDestroyed()) return;
        backupFinished = true;
        if (updateReady) return void installUpdateAndRestart(win);
        win.close();
      });
    });
    win.on('closed', () => {
      if (mainWindow === win) mainWindow = null;
    });

    // 화면을 다시 불러오면(Ctrl+R·충돌 뒤 재로드) 로그인은 두고 잠급니다: PIN·비밀번호로 풀기 전에는 데이터 열쇠를 주지 않아
    // 잠금 화면을 건너뛰지 못합니다. 개발 서버의 자동 새로고침은 제외.
    const reloadGuard = createReloadGuard(() => {
      if (!DEV_URL) auth.lock();
    });
    win.webContents.on('did-finish-load', reloadGuard);

    if (DEV_URL) void win.loadURL(DEV_URL);
    else void win.loadURL('app://local/index.html');
    return win;
  }


  // 복원 기록(시작·완료·실패)을 오류 로그에 남깁니다. 개인정보 없이 파일 이름·연도·건수만, 형식이 틀리면 무시합니다.
  ipcMain.on('restore:log', (event, e) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return;
    const r = parseRestoreLog(e);
    if (!r) return;
    if (r.stage === 'fail') log.warn('restore fail', r.entry);
    else log.info(`restore ${r.stage}`, r.entry);
  });

  // 저장한 파일을 기본 프로그램으로 열기 / 탐색기에서 위치 보기. 성공 시 빈 문자열, 실패 시 오류 문구를 반환합니다.
  handle('file:open', async (_event, file) => {
    if (typeof file !== 'string' || !savedFiles.has(file)) return '이 앱에서 저장한 파일만 열 수 있습니다.';
    return shell.openPath(file);
  });
  handle('file:show', (_event, file) => {
    if (typeof file !== 'string' || !savedFiles.has(file)) return false;
    shell.showItemInFolder(file);
    return true;
  });

  // PDF 저장: 현재 화면을 인쇄 모양(A4 가로, @page)대로 PDF로 만들어 저장 위치를 선택하게 합니다. 저장하면 download:done으로 알립니다.
  handle('report:save-pdf', async (event, name) => {
    if (typeof name !== 'string' || !PDF_NAME.test(name)) throw new Error('잘못된 파일 이름');
    const win = BrowserWindow.fromWebContents(event.sender);
    const res = await dialog.showSaveDialog(win, {
      title: 'PDF 저장',
      defaultPath: path.join(app.getPath('downloads'), name),
      filters: [{ name: 'PDF 파일', extensions: ['pdf'] }],
    });
    if (res.canceled || !res.filePath) return false;
    const data = await event.sender.printToPDF({ preferCSSPageSize: true, printBackground: true });
    await fs.writeFile(res.filePath, data);
    savedFiles.add(res.filePath);
    if (!win.isDestroyed()) win.webContents.send('download:done', { path: res.filePath, name: path.basename(res.filePath) });
    return true;
  });

  // 기부금영수증 성도별 PDF(관리자·재정담당만): 저장 창 없이 문서 폴더(또는 고른 폴더)\2026_기부금_영수증\성도_1234\ 에 씁니다.
  // 경로는 main이 만들고 화면은 이름 조각과 표식만 넘깁니다. OneDrive 안에는 쓰지 않습니다(헌금 자료가 클라우드로 나가지 않게).
  const receiptBases = new Map(); // 표식 → [다른 위치 고르기]로 고른 폴더(앱을 끄면 사라짐)
  let receiptBaseSeq = 0;
  const receiptBaseDir = (base) => (base === 'documents' ? app.getPath('documents') : receiptBases.get(base));
  const baseInfo = (dir) => ({ label: dir, onOneDrive: isOnOneDrive(dir) });
  handle('receipt:base-info', async () => {
    if (!(await roleIs('admin', 'finance'))) return { error: NOT_ALLOWED };
    return baseInfo(app.getPath('documents'));
  });
  handle('receipt:pick-base', async (event) => {
    if (!(await roleIs('admin', 'finance'))) return { error: NOT_ALLOWED };
    const win = BrowserWindow.fromWebContents(event.sender);
    const res = await dialog.showOpenDialog(win, { title: '영수증을 저장할 폴더 고르기', properties: ['openDirectory', 'createDirectory'] });
    if (res.canceled || !res.filePaths[0]) return null;
    const token = `pick:${++receiptBaseSeq}`;
    receiptBases.set(token, res.filePaths[0]);
    return { token, ...baseInfo(res.filePaths[0]) };
  });
  handle('receipt:save-pdf-to', async (event, base, top, folder, file) => {
    try {
      if (!(await roleIs('admin', 'finance'))) return { error: NOT_ALLOWED };
      const dir = typeof base === 'string' ? receiptBaseDir(base) : undefined;
      if (!dir) return { error: '저장 위치를 다시 골라 주세요.' };
      if (isOnOneDrive(dir)) return { error: 'OneDrive 폴더에는 저장할 수 없습니다.' };
      const target = receiptFilePath(dir, top, folder, file);
      const data = await event.sender.printToPDF({ preferCSSPageSize: true, printBackground: true });
      const saved = await writeNewFile(target, data);
      savedFiles.add(saved);
      return { path: saved };
    } catch (err) {
      return { error: String((err && err.message) || err) };
    }
  });

  // 프로그램 업데이트: 사용자가 [업데이트 확인]을 누를 때만 GitHub 릴리스에 접속합니다(평소에는 인터넷을 쓰지 않음).
  // 바뀐 블록만 내려받고(차등 업데이트), 설치는 사용자가 앱을 닫을 때(종료 백업이 끝난 뒤) 합니다. 강제로 다시 시작하지 않습니다.
  let updater = null;
  let updateReady = false; // 내려받기가 끝나 닫을 때 설치할 업데이트가 있음
  /**
   * 닫을 때 설치: 화면 없이 설치한 뒤 앱을 다시 엽니다. 설치 중(약 15초)에 사용자가 앱을 직접 열면 설치 프로그램이 그 앱을 닫아
   * 입력 중이던 내용이 사라지므로, 기다리라고 먼저 알립니다. Windows 종료 때(session-end)는 이 길을 타지 않고
   * autoInstallOnAppQuit가 다시 열지 않고 설치합니다.
   */
  async function installUpdateAndRestart(win) {
    await dialog.showMessageBox(win, {
      type: 'info',
      buttons: ['확인'],
      message: '업데이트를 설치합니다.',
      detail: '설치가 끝나면 앱이 자동으로 다시 열립니다(30초쯤 걸립니다). 그동안 앱을 직접 열지 말고 기다려 주세요.',
    });
    getUpdater().quitAndInstall(true, true); // 화면 없이 설치, 끝나면 앱 실행. 성공하면 곧바로 앱이 종료됩니다.
    // 설치 파일을 못 찾는 등으로 설치를 시작하지 못하면(로그에 남음) 그냥 닫습니다.
    setTimeout(() => !win.isDestroyed() && win.close(), 3000);
  }
  const getUpdater = () => {
    if (!updater) {
      updater = require('electron-updater').autoUpdater;
      updater.autoDownload = false;
      updater.autoInstallOnAppQuit = true;
      updater.logger = log;
    }
    return updater;
  };
  const updateError = (err) => {
    const msg = String((err && err.message) || err);
    log.warn('update error', msg);
    if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|ECONNRESET|net::/i.test(msg)) return '인터넷에 연결할 수 없습니다. 연결을 확인한 뒤 다시 시도하세요.';
    if (/404|latest\.yml|No published versions|Cannot find/i.test(msg)) return '올라온 업데이트를 찾지 못했습니다.';
    return '업데이트를 확인하지 못했습니다. 잠시 뒤 다시 시도하세요.';
  };
  handle('update:check', async () => {
    const current = app.getVersion();
    if (!(await roleIs('admin', 'finance'))) return { current, error: NOT_ALLOWED }; // 업데이트는 관리자·재정담당만
    if (!app.isPackaged) return { current, error: '설치한 앱에서만 업데이트를 확인할 수 있습니다.' };
    try {
      const res = await getUpdater().checkForUpdates();
      const latest = res && res.updateInfo ? res.updateInfo.version : current;
      return { current, latest, available: !!(res && res.isUpdateAvailable) };
    } catch (err) {
      return { current, error: updateError(err) };
    }
  });
  let downloading = null;
  handle('update:download', async (event) => {
    if (!(await roleIs('admin', 'finance'))) return { error: NOT_ALLOWED };
    if (!app.isPackaged) return { error: '설치한 앱에서만 업데이트할 수 있습니다.' };
    if (downloading) return downloading; // 단추를 여러 번 눌러도 한 번만 내려받습니다.
    const u = getUpdater();
    const onProgress = (p) => {
      if (!event.sender.isDestroyed()) event.sender.send('update:progress', Math.round(p.percent));
    };
    u.on('download-progress', onProgress);
    downloading = u
      .downloadUpdate()
      .then(() => ((updateReady = true), { ready: true }))
      .catch((err) => ({ error: updateError(err) }))
      .finally(() => {
        u.removeListener('download-progress', onProgress);
        downloading = null;
      });
    return downloading;
  });

  // 이메일 + 비밀번호 로그인(계정 목록 electron/userStore.cjs, 세션 electron/auth.cjs). 인터넷을 쓰지 않습니다.
  // 비밀번호는 화면에서 main으로 한 번 건너와 해시와 비교한 뒤 버리고, 화면에는 계정(이메일·역할)만 돌려줍니다.
  // 기본 관리자 이메일은 authConfig.cjs(실제 값은 git에 없는 authConfig.local.cjs). 개발 실행에서만 환경변수가 우선합니다.
  const devEnv = (name) => (!app.isPackaged && process.env[name]) || '';
  // 저장 데이터를 잠그는 열쇠(electron/dataKey.cjs). 계정 목록의 앵커(목록이 없어졌을 때 다시 관리자가 될 계정)도 이 파일에 함께 둡니다.
  const dataKeys = createDataKeyStore({ safeStorage, dir: app.getPath('userData'), log, stamp });
  // 장부 저장소(electron/ledgerDb.cjs): 데이터 열쇠로 파일 전체를 암호화한 SQLite. 로그인한 뒤 ledger:open으로 엽니다.
  const ledger = createLedgerDb({ dir: app.getPath('userData') });
  // 계정 목록은 DPAPI로 잠가 둡니다(메모장으로 고치면 풀리지 않아 거절).
  const defaultAdmin = devEnv('STEWARD_DEFAULT_ADMIN') || authConfig.defaultAdmin;
  const users = createUserStore({
    dir: app.getPath('userData'),
    seal: (text) => safeStorage.encryptStringAsync(text),
    open: async (buf) => (await safeStorage.decryptStringAsync(buf)).result,
    anchor: { get: dataKeys.getAnchor, set: dataKeys.setAnchor },
    defaultAdmin,
    // 본인 확인 목록 토큰 파일이 없는 PC면 관리자가 초기화한 계정은 확인 없이 비밀번호를 만듭니다(파일이 있으면 풀리지 않아도 확인 요구).
    // verifyList는 아래에서 만들고, 이 함수는 로그인 화면에서만 부릅니다.
    verifyListReady: () => verifyList.saved(),
  });

  const auth = createAuth({ login: users.login });
  // 로그인·역할 검사(electron/guards.cjs): 호출마다 계정 목록에서 역할·중지 여부를 다시 읽습니다.
  const { freshSession, withSession, roleIs, adminOnly } = createGuards({ auth, users, notAllowed: NOT_ALLOWED });
  // 오류 → { error }(5번 틀려 막혔으면 남은 초 waitSeconds도). 로그에는 이메일·비밀번호 없이 사유 문구만 남깁니다.
  const errorOf = (where, err) => {
    log.warn(where, err && err.message);
    return { error: String((err && err.message) || err), ...(err && err.waitSeconds ? { waitSeconds: err.waitSeconds } : {}) };
  };
  const str = (v) => (typeof v === 'string' ? v : '');
  const verified = createVerifiedEmails(); // 본인 확인 기록(5분, 한 번만, 로그인하면 지움)
  let verifying = null; // 열린 확인 창(한 번에 하나)

  /**
   * 확인 창에서 본인 확인용 Access 앱 주소(authConfig.verifyUrl)를 엽니다. Cloudflare 로그인(일회용 PIN)을 마치고 그 주소로 돌아오면
   * Access가 남긴 CF_Authorization 쿠키를 읽어 PC 앱이 직접 검증합니다(보고서 웹 Worker는 쓰지 않음). 창을 닫으면 실패.
   */
  function openVerifyWindow({ verifyUrl, accessTeam, verifyAud }) {
    const target = new URL(verifyUrl);
    // 메모리에만 있는 세션을 매번 비우고 씁니다(앞사람의 확인이 남지 않게, 앱 화면 세션과도 따로).
    const ses = session.fromPartition('email-verify');
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false)); // 카메라·알림 등 권한은 주지 않음
    return new Promise((resolve, reject) => {
      const win = new BrowserWindow({
        width: 520,
        height: 720,
        parent: mainWindow ?? undefined,
        modal: !!mainWindow,
        title: '이메일 본인 확인',
        autoHideMenuBar: true,
        webPreferences: { session: ses, contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false, devTools: !app.isPackaged },
      });
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      let done = false;
      const finish = (err, email) => {
        if (done) return;
        done = true;
        if (!win.isDestroyed()) win.close();
        if (err) reject(err);
        else resolve(email);
      };
      win.on('closed', () => finish(new Error('본인 확인 창을 닫았습니다.')));
      // 로그인 전에는 팀 도메인(로그인 화면)에 있으므로, 본인 확인 주소로 돌아왔을 때만 쿠키를 봅니다(그 주소가 보여 주는 내용은 쓰지 않음).
      win.webContents.on('did-navigate', (_e, url) => {
        let at;
        try {
          at = new URL(url);
        } catch {
          return;
        }
        if (at.origin !== target.origin || !at.pathname.startsWith(target.pathname)) return;
        ses.cookies
          .get({ url: target.href, name: 'CF_Authorization' })
          .then(async (cookies) => {
            if (!cookies.length) return; // 아직 로그인 전(Access가 곧 로그인 화면으로 보냄)
            finish(null, await verifyAccessJwt(cookies[0].value, { teamDomain: accessTeam, aud: verifyAud, fetch: (u, init) => net.fetch(u, init) }));
          })
          .catch((err) => {
            log.warn('verify-email', err.message);
            finish(err);
          });
      });
      // 로그인 목록에 없는 이메일은 Cloudflare가 PIN을 보내지 않고 화면에 안내만 합니다.
      ses
        .clearStorageData()
        .then(() => win.loadURL(target.href))
        .catch((err) => finish(new Error(`본인 확인 화면을 열지 못했습니다(인터넷 연결을 확인하세요): ${err.message}`)));
    });
  }
  const answer = (where, fn) => async (_event, ...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      return errorOf(where, err);
    }
  };
  handle('auth:status', async () => {
    const me = await freshSession();
    if (!me) return { ...auth.status(), email: null, role: null, hasPin: false, isDefaultAdmin: false };
    const now = await users.current(me.sub);
    return { ...auth.status(), email: me.email, role: me.role, hasPin: await users.hasPin(me.sub), isDefaultAdmin: !!now?.isDefaultAdmin };
  });
  // 로그인 화면: 이메일을 넣으면 상태(가입하기·비밀번호 만들기·비밀번호 입력·승인 대기·사용 중지)를 알려 줍니다.
  handle('auth:lookup', answer('auth lookup', (email) => users.lookup(str(email))));
  handle('auth:sign-up', answer('auth sign-up', async (f) => (await users.signUp({ email: str(f?.email), password: str(f?.password) }), { ok: true })));
  handle('auth:create-password', answer('auth create-password', async (f) => {
    const email = str(f?.email);
    await users.createPassword({ email, password: str(f?.password), emailVerified: verified.take(email) });
    return { ok: true };
  }));
  handle(
    'auth:login',
    answer('auth login', async (f) => {
      const { email, role } = await auth.login({ email: str(f?.email), password: str(f?.password) });
      verified.clear(); // 로그인한 뒤에는 남은 본인 확인을 쓰지 못하게
      return { email, role };
    }),
  );
  handle('auth:recover', answer('auth recover', async (f) => {
    const email = str(f?.email);
    await users.recover({ email, password: str(f?.password), emailVerified: verified.take(email) });
    return { ok: true };
  }));
  // 이메일 본인 확인: Cloudflare 로그인 창(일회용 PIN)으로 확인된 이메일이 넣은 이메일과 같으면 5분 동안 비밀번호 만들기·재설정을 한 번 허용합니다.
  handle('auth:verify-email', async (_event, email) => {
    try {
      const mail = mailOf(email);
      const { verifyUrl, accessTeam, verifyAud } = authConfig;
      if (!verifyUrl || !accessTeam || !verifyAud) throw new Error('이 앱에는 이메일 본인 확인 설정이 없습니다. 앱을 만든 사람에게 문의하세요.');
      verifying ??= openVerifyWindow({ verifyUrl, accessTeam, verifyAud }).finally(() => (verifying = null));
      const got = await verifying;
      if (got !== mail) throw new Error(`다른 이메일(${got})로 확인했습니다. ${mail}로 다시 확인하세요.`);
      verified.grant(mail);
      return { ok: true };
    } catch (err) {
      return errorOf('auth verify-email', err);
    }
  });
  handle('auth:change-password', withSession(async (me, current, next) => (await users.changePassword(me.sub, str(current), str(next)), { ok: true })));
  // 잠금 풀기(PIN이 없거나 [비밀번호로 풀기]). 계정이 중지·삭제됐으면 로그아웃시킵니다.
  handle(
    'auth:unlock-password',
    withSession(
      async (me, password) => {
        try {
          await users.verifyPassword(me.sub, str(password));
          auth.unlock();
          return { ok: true };
        } catch (err) {
          if (err && err.gone) auth.logout();
          return errorOf('auth unlock', err);
        }
      },
      { whileLocked: true },
    ),
  );
  // 자동 잠금 해제용 PIN: 로그인한 계정의 것만 다룹니다. 5회 연속 실패하면 PIN을 지우고 로그아웃시켜 비밀번호 로그인으로 돌려보냅니다.
  handle('auth:set-pin', withSession(async (me, pin) => (await users.setPin(me.sub, pin), { ok: true })));
  handle(
    'auth:verify-pin',
    withSession(
      async (me, pin) => {
        const r = await users.verifyPin(me.sub, pin);
        if (r.ok) auth.unlock();
        if (r.locked) auth.logout();
        return r;
      },
      { whileLocked: true },
    ),
  );
  // 데이터 열쇠는 로그인한 사람에게만 화면(렌더러)으로 넘깁니다. 화면은 WebCrypto로 한 번 가져온 뒤 값을 버립니다.
  // 열쇠를 풀 수 없으면 code를 함께 보내 화면이 '저장소가 비었으면 새로 시작 / 데이터가 있으면 안내'를 정하게 합니다.
  handle(
    'data:key',
    withSession(async (me) => {
      // 화면에 열쇠를 주는 것은 예전 저장소(IndexedDB)를 옮길 때뿐입니다. 옮기기를 마쳤으면 주지 않습니다.
      if (ledger.isOpen() && ledger.call('migrated', [], me.role)) return { error: '데이터 열쇠가 더 이상 필요하지 않습니다.' };
      try {
        return { key: (await dataKeys.getDataKey()).toString('base64') };
      } catch (err) {
        log.warn('data key', err && err.code);
        return { error: String((err && err.message) || err), code: err && err.code };
      }
    }),
  );
  // 장부 저장소 열기(로그인 뒤). 열쇠를 풀 수 없으면 DATA_KEY_UNREADABLE, 열쇠는 풀리는데 파일과 맞지 않으면 KEY_MISMATCH를 code로 돌려주고
  // hasData(저장소 파일이 있는지)를 함께 보내 화면이 '비었으면 새로 시작 / 데이터가 있으면 안내'를 정하게 합니다.
  handle(
    'ledger:open',
    withSession(async () => {
      if (ledger.isOpen()) return { ok: true };
      let key;
      try {
        key = await dataKeys.getDataKey();
      } catch (err) {
        log.warn('data key', err && err.code);
        return { error: String((err && err.message) || err), code: err && err.code, hasData: ledger.exists() };
      }
      try {
        ledger.open(key);
        return { ok: true };
      } catch (err) {
        log.warn('ledger open', err && err.code);
        if (err && err.code === 'SQLITE_NOTADB') return { error: '데이터 열쇠가 저장된 데이터와 맞지 않습니다(열쇠 파일이 지워졌거나 바뀌었습니다).', code: 'KEY_MISMATCH', hasData: true };
        return { error: String((err && err.message) || err), code: err && err.code };
      }
    }),
  );
  // 저장소 함수 호출. 커밋의 역할은 여기서 로그인 정보로 채웁니다(화면을 우회해도 열람자는 쓸 수 없음).
  handle(
    'ledger:call',
    withSession(async (me, method, args) => {
      try {
        return { value: ledger.call(String(method), args, me.role) };
      } catch (err) {
        if (err && String(err.code || '').startsWith('SQLITE_')) log.warn('ledger', method, err.code);
        return { error: String((err && err.message) || err), code: err && err.code };
      }
    }),
  );
  // 새로 시작(관리자, 화면에서 확인한 뒤): 열 수 없는 저장소 파일을 지우지 않고 .old로 남기고 빈 저장소를 엽니다.
  // 열쇠를 풀 수 없으면 열쇠도 .old로 남기고 새로 만듭니다. 지금 열쇠로 열리는 멀쩡한 파일은 건드리지 않습니다.
  handle(
    'ledger:start-over',
    adminOnly(async () => {
      let key = null;
      try {
        key = await dataKeys.getDataKey();
      } catch (err) {
        if (!err || err.code !== 'DATA_KEY_UNREADABLE') throw err;
      }
      if (key && ledger.opensWith(key)) return { error: '데이터 열쇠가 정상이라 지우지 않습니다. 앱을 다시 시작해 보세요.' };
      if (!key) key = await dataKeys.replaceUnreadable();
      ledger.retire(stamp());
      ledger.open(key);
      log.info('ledger start over');
      return { ok: true };
    }),
  );
  // main이 막는 역할 제한: 계정·역할 관리는 관리자만, 업데이트·직접 백업 만들기는 관리자·재정담당만.
  // 헌금 저장·복원·초기화·연도 잠금은 장부 저장소의 commit이 세션 역할로 막습니다(ledger:call, src/services/storage/ledgerStore.ts).
  handle('users:list', adminOnly(async () => ({ users: await users.list() })));
  handle('users:log', adminOnly(async () => ({ log: await users.log(), rebuiltAt: await users.rebuiltAt() })));
  handle('users:ack-rebuilt', adminOnly(async (me) => (await users.ackRebuilt(me.email), { ok: true })));
  // 승인하거나 [다시 사용]하면 이메일 본인 확인 목록(Cloudflare)에 넣고, 승인된 계정을 지우면 뺍니다. 실패해도 계정 변경은 그대로 두고 경고만 돌려줍니다.
  const syncVerifyList = async (op, email) => {
    try {
      await verifyList.edit(op, email);
      return {};
    } catch (err) {
      const what = op === 'add' ? '넣지' : '빼지';
      return { warning: `계정은 바꿨지만 이메일 본인 확인 목록에 ${what} 못했습니다: ${err.message} 관리자가 Cloudflare에서 직접 고치세요.` };
    }
  };
  handle('users:approve', adminOnly(async (me, email, role) => {
    await users.approve(str(email), role, me.email);
    return { ok: true, ...(await syncVerifyList('add', mailOf(email))) };
  }));
  handle('users:remove', adminOnly(async (me, email) => {
    const mail = mailOf(email);
    const was = (await users.list()).find((u) => u.email === mail);
    await users.remove(mail, me.email);
    return { ok: true, ...(was && !was.pending ? await syncVerifyList('remove', mail) : {}) }; // 가입 신청 거절은 목록에 없음
  }));
  handle('users:reset-password', adminOnly(async (me, email) => (await users.resetPassword(str(email), me.email), { ok: true })));
  handle('users:set-role', adminOnly(async (me, email, role) => (await users.setRole(email, role, me.email), { ok: true })));
  handle('users:set-disabled', adminOnly(async (me, email, disabled) => {
    await users.setDisabled(email, !!disabled, me.email);
    return { ok: true, ...(disabled ? {} : await syncVerifyList('add', mailOf(email))) }; // 중지된 동안 토큰을 저장했으면 목록에 빠져 있음
  }));
  handle('auth:logout', () => auth.logout());

  // 보고서 클라우드 업로드(electron/cloudUpload.cjs): 누를 때만 인터넷에 접속합니다. 화면 CSP(connect-src 'self')는 그대로 두고 main이 보냅니다.
  // 올리기는 관리자·재정담당(역할 표 report:cloud), 연결 정보 저장·[연결 확인]은 관리자만. 토큰 비밀값은 화면으로 돌려주지 않습니다.
  // 두 저장소가 함께 쓰는 것: 앱 데이터 폴더, DPAPI 잠그기·풀기, Electron의 네트워크(프록시 설정을 따름)
  const store = {
    dir: app.getPath('userData'),
    seal: (text) => safeStorage.encryptStringAsync(text),
    open: async (buf) => (await safeStorage.decryptStringAsync(buf)).result,
    fetch: (url, init) => net.fetch(url, init),
    log,
  };
  const cloud = createCloudStore(store);
  // 확인 목록(Zero Trust 이메일 목록)은 PC 앱이 Cloudflare API를 직접 부릅니다(보고서 웹과 상관없음). 토큰은 관리자가 넣고 DPAPI로 잠가 둠.
  const verifyList = createVerifyList({ ...store, accountId: authConfig.cfAccountId, listId: authConfig.verifyListId });
  handle('verify-list:status', adminOnly(() => verifyList.status()));
  // 저장하면서 기본 관리자와 이미 승인된 계정(사용 중지 제외)도 목록에 넣습니다(승인 때 자동으로 넣는 길을 타지 않은 계정).
  handle('verify-list:save-token', adminOnly(async (_me, token) => {
    const emails = (await users.list()).filter((u) => !u.pending && !u.disabled).map((u) => u.email);
    return { ok: true, added: await verifyList.saveToken(str(token), [defaultAdmin, ...emails]) };
  }));
  const staffOnly = (fn) => withSession(async (me, ...args) => (me.role === 'admin' || me.role === 'finance' ? fn(me, ...args) : { error: NOT_ALLOWED }));
  handle('cloud:status', staffOnly(() => cloud.status()));
  handle('cloud:config-save', adminOnly(async (_me, form) => (await cloud.saveConfig(form), { ok: true })));
  handle('cloud:health', adminOnly(() => cloud.health()));
  handle('cloud:upload', staffOnly((_me, key, body) => cloud.upload(str(key), str(body))));

  app.whenReady().then(() => {
    // 카메라·위치·알림·클립보드 같은 권한은 모두 거부하고, 브라우저 저장소(옮기기 전의 예전 저장소 등)가 자동 정리되지 않게 하는 영구 저장소(persistent-storage)만 허용합니다.
    const ALLOWED_PERMISSIONS = new Set(['persistent-storage']);
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => callback(ALLOWED_PERMISSIONS.has(permission)));
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
    protocol.handle('app', async (request) => {
      const { pathname } = new URL(request.url);
      let rel;
      try {
        rel = decodeURIComponent(pathname).replace(/^\/+/, '') || 'index.html';
      } catch {
        return new Response('Bad Request', { status: 400 });
      }
      const file = path.normalize(path.join(DIST, rel));
      if (!file.startsWith(DIST + path.sep)) return new Response('Forbidden', { status: 403 });
      const res = await net.fetch(pathToFileURL(file).toString());
      const headers = new Headers(res.headers);
      headers.set('Content-Security-Policy', CSP);
      headers.set('X-Content-Type-Options', 'nosniff');
      return new Response(res.body, { status: res.status, headers });
    });
    Menu.setApplicationMenu(null); // 기본 메뉴의 다시 불러오기(Ctrl+R)·확대 같은 단축키를 없앱니다(다시 불러오면 잠금 화면이 사라지므로)
    mainWindow = createWindow();
    // Windows를 잠그거나(Win+L) 절전에 들어가면 화면도 바로 잠급니다(15분 자동 잠금을 기다리지 않음). 함께 쓰는 사무실 PC에서 자리를 비울 때.
    const lockScreen = () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('system:lock');
    };
    powerMonitor.on('lock-screen', lockScreen);
    powerMonitor.on('suspend', lockScreen);
  });

  app.on('window-all-closed', () => app.quit());
  // 저장소 파일을 닫아 WAL 내용을 본 파일로 옮깁니다(닫지 않아도 커밋한 것은 남지만 다음 실행이 빨라짐).
  app.on('will-quit', () => ledger.close());
}
