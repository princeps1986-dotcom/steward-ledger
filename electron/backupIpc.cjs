// 백업(electron/main.cjs에서 떼어 냄): 자동·직접 백업 쓰기 세션, 종료 백업(runAutoBackup), 복원할 파일 확인·읽기, 자동 백업 상태.
// 처리기는 main의 handle(앱 창의 맨 위 화면만 받음)로 등록합니다. roleIs는 main에서 나중에 만들어지므로 부를 때 찾습니다.
const path = require('node:path');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { staleTemps, backupsToPrune, isFullBackup, fullBackups } = require('./dataPaths.cjs');
const { createPcKeyStore } = require('./pcKey.cjs');
const { verifyBackupFile, isEncryptedFile } = require('./backupVerify.cjs');
const { createBackupReaders } = require('./backupReader.cjs');
const { pcHeader, passwordHeader, parseHeader, deriveKey, createEncryptStream } = require('./backupCrypto.cjs');

/** 반환: runAutoBackup(win) — 창을 닫을 때 main이 부릅니다(true = 닫아도 됨). */
function registerBackupIpc({ app, ipcMain, dialog, BrowserWindow, safeStorage, log, handle, roleIs, stamp, notAllowed, timeoutMs }) {
  const statusFile = () => path.join(app.getPath('userData'), 'auto-backup-status.json');
  // 포장하지 않은 실행(스모크 시험 등)에서만 환경 변수로 백업 폴더를 바꿀 수 있습니다(실제 문서 폴더를 건드리지 않고 시험하려는 용도).
  // 기본 백업 폴더는 앱 데이터 폴더 안(%APPDATA%\StewardLedger\backup)입니다. 설치 폴더는 업데이트·재설치 때 통째로 지워지므로 쓰지 않습니다.
  const defaultBackupDir = () => (!app.isPackaged && process.env.STEWARD_TEST_BACKUP_DIR) || path.join(app.getPath('userData'), 'backup');

  async function writeStatus(status) {
    try {
      await fs.writeFile(statusFile(), JSON.stringify(status), 'utf8');
    } catch {
      /* 상태 기록 실패는 무시 */
    }
  }

  /** pick(파일 이름들)이 고른 파일을 지웁니다. */
  async function removeFiles(dir, pick) {
    for (const n of pick(await fs.readdir(dir))) await fs.unlink(path.join(dir, n)).catch(() => undefined);
  }
  // 쓰다 끊긴 임시 파일은 백업이 시작되기 전인 지금만 지웁니다(실행 중 정리는 다른 백업이 쓰는 .tmp를 지울 수 있음).
  void removeFiles(defaultBackupDir(), staleTemps).catch(() => undefined);

  // 자동 백업은 렌더러가 월 단위 줄(NDJSON)을 하나씩 보내면 main이 해시를 이어 계산하며 gzip 파일로 바로 씁니다.
  // 전체 JSON을 메모리에 만들지 않으므로 데이터가 커도 메모리가 한 달치 수준에 머뭅니다.
  let autoSession = null;
  // 세션의 파일 핸들을 바로 닫고 임시 파일을 지웁니다(지우기는 기다릴 수 있게 Promise로 돌려줌).
  const closeSession = (s) => {
    s.gz.destroy();
    s.out.destroy();
    return fs.unlink(s.tmp).catch(() => undefined);
  };
  async function abortAutoSession() {
    const s = autoSession;
    autoSession = null;
    if (s) await closeSession(s);
  }
  // 세션 번호: 서로 다른 백업(주기·종료·직접)이 겹쳐도 줄이 섞이지 않게 합니다(새로 시작하면 이전 세션은 취소됨).
  let sessionCounter = 0;
  const SAFE_STREAM_NAME_RE = /^[A-Za-z0-9_-]+\.slbk$/;

  // 자동 백업(종료·주기)을 잠그는 이 PC의 키(electron/pcKey.cjs). 예전 키(.old)도 풀어 보는 pcKeyFor로 백업 머리말의 키 식별값에 맞는 키를 찾습니다.
  const { getPcKey, pcKeyFor } = createPcKeyStore({ safeStorage, dir: app.getPath('userData'), log, stamp });
  const OTHER_PC = '다른 PC(또는 Windows를 다시 설치하기 전)에서 만든 자동 백업이라 이 PC에서는 열 수 없습니다. PC를 옮길 때는 암호를 건 직접 백업을 쓰세요.';
  /** 백업 파일 머리말에 맞는 키: 자동 백업은 이 PC의 키(예전 키 포함, 맞는 것이 없으면 거절), 직접 백업은 사용자 암호에서 만든 키 */
  const keyForFile = (password) => async (h) => {
    if (h.mode === 'pc') {
      const key = await pcKeyFor(h.keyId);
      if (!key) throw new Error(`백업 파일 검증 실패: ${OTHER_PC}`);
      return key;
    }
    if (typeof password !== 'string' || !password) throw new Error('백업 파일 검증 실패: 암호를 입력하세요.');
    return deriveKey(password, h.salt, h.iterations);
  };

  function startSession(file, kind, lock) {
    // 이전 세션이 남아 있으면 동기로 닫고 임시 파일을 지웁니다(겹쳐 시작될 때 파일 핸들·.tmp가 남지 않도록).
    if (autoSession) void closeSession(autoSession);
    const tmp = `${file}.tmp`;
    const out = fsSync.createWriteStream(tmp);
    const gz = zlib.createGzip();
    const enc = createEncryptStream(lock.header, lock.key); // 줄 → gzip → 암호화 → 임시 파일
    const sess = { id: ++sessionCounter, kind, file, tmp, out, gz, enc, lock, hash: crypto.createHash('sha256'), error: null };
    // 한 곳이라도 실패하면(디스크 가득 참 등) 압축도 닫습니다: 닫지 않으면 기다리던 쓰기의 답이 오지 않아 백업이 끝없이 멈춥니다.
    const onError = (e) => {
      sess.error ??= e;
      gz.destroy(e);
    };
    for (const s of [out, gz, enc]) s.on('error', onError);
    gz.pipe(enc).pipe(out);
    autoSession = sess;
    return sess.id;
  }
  // 백업 시작. kind: close(종료 때) · periodic(앱을 쓰는 동안) · manual(저장 위치를 고름, 취소하면 null)
  handle('backup:begin', async (event, spec) => {
    const kind = spec && spec.kind;
    // 종료·주기 백업도 로그인한 사람만(로그인 전에 만든 빈 파일이 '최신 종료 백업'이 되거나 보관 정리로 진짜 백업을 밀어내지 않게)
    if (!(await roleIs('admin', 'finance', 'viewer'))) throw new Error(notAllowed);
    if (kind === 'manual' && !(await roleIs('admin', 'finance'))) throw new Error(notAllowed); // 직접 백업 만들기는 관리자·재정담당만
    if (kind === 'manual') {
      if (typeof spec.name !== 'string' || !SAFE_STREAM_NAME_RE.test(spec.name)) throw new Error('잘못된 백업 요청');
      // 직접 백업은 사용자가 정한 암호로만 잠급니다(앱은 암호를 저장하지 않음).
      if (typeof spec.password !== 'string' || spec.password.length < 10 || spec.password.length > 256) throw new Error('암호는 10자 이상이어야 합니다.');
      const win = BrowserWindow.fromWebContents(event.sender);
      const res = await dialog.showSaveDialog(win, {
        title: '백업 파일 저장',
        // 자동 백업 폴더(앱 데이터 안)는 Windows를 다시 설치하면 함께 지워지므로, 직접 백업은 문서 폴더에서 시작합니다.
        defaultPath: path.join(app.getPath('documents'), spec.name),
        filters: [{ name: '청지기 장부 백업 파일', extensions: ['slbk'] }],
      });
      if (res.canceled || !res.filePath) return null;
      return startSession(res.filePath, kind, await passwordHeader(spec.password));
    }
    if (kind !== 'close' && kind !== 'periodic') throw new Error('잘못된 백업 종류');
    const d = defaultBackupDir(); // 화면이 보낸 dir은 쓰지 않습니다.
    await fs.mkdir(d, { recursive: true });
    const key = await getPcKey();
    return startSession(path.join(d, `${kind === 'periodic' ? 'autosave' : 'backup'}_${stamp()}.slbk`), kind, { header: pcHeader(key), key });
  });
  const sessionOf = (id) => {
    const s = autoSession;
    if (!s || s.id !== id) throw new Error('백업이 취소되었거나 시작되지 않았습니다.');
    return s;
  };
  handle('backup:write', (_event, id, line) => {
    const s = sessionOf(id);
    if (typeof line !== 'string') throw new Error('잘못된 백업 줄');
    if (s.error) throw s.error;
    s.hash.update(line);
    return new Promise((resolve, reject) => s.gz.write(line, (err) => (err ? reject(err) : resolve(true))));
  });
  // 같은 대상 파일로 처음부터 다시 씁니다(백업하는 도중 내역이 달을 넘어 옮겨져 다시 읽어야 할 때; 저장 대화상자를 다시 열지 않음).
  handle('backup:restart', async (_event, id) => {
    const s = sessionOf(id);
    await abortAutoSession();
    return startSession(s.file, s.kind, s.lock);
  });
  handle('backup:abort', async (_event, id) => {
    if (autoSession && autoSession.id === id) await abortAutoSession();
    return true;
  });
  handle('backup:end', async (_event, id) => {
    const s = sessionOf(id);
    if (s.error) throw s.error;
    // 끝 줄: 앞의 모든 줄에 대한 SHA-256. 복원할 때 이 값으로 파일이 온전한지 확인합니다.
    const endLine = `${JSON.stringify({ t: 'end', sha256: s.hash.digest('hex') })}\n`;
    // 마무리하는 동안 새 백업이 시작돼도 이 세션을 강제로 닫지 않도록 먼저 떼어 냅니다(닫히면 'finish'가 오지 않아 영원히 기다림).
    autoSession = null;
    await new Promise((resolve, reject) => {
      s.out.once('finish', resolve);
      s.out.once('error', reject);
      s.gz.once('error', reject);
      s.enc.once('error', reject);
      s.gz.end(endLine);
    }).catch(async (err) => {
      s.gz.destroy();
      s.out.destroy();
      await fs.unlink(s.tmp).catch(() => undefined); // 떼어 낸 세션은 abort가 정리하지 않으므로 여기서 지웁니다.
      throw err;
    });
    try {
      await verifyBackupFile(s.tmp, () => s.lock.key);
    } catch (err) {
      await fs.unlink(s.tmp).catch(() => undefined); // 검증에 실패한 파일은 남기지 않습니다(이미 있는 좋은 백업은 그대로)
      throw err;
    }
    // 임시 파일에 다 쓰고 검증한 뒤 이름을 바꿔, 쓰는 도중 전원이 꺼져도 잘린 백업 파일이 남지 않게 합니다.
    // 이름을 바꾸기 전에 디스크에 내려, 정전 직후 바뀐 이름의 파일이 비어 있지 않게 합니다.
    const fh = await fs.open(s.tmp, 'r+');
    try {
      await fh.sync();
    } finally {
      await fh.close();
    }
    await fs.rename(s.tmp, s.file);
    // 오래된 파일 정리는 종료·주기 백업만(직접 백업과 예전 긴급 백업 파일은 지우지 않음). 정리 실패로 이미 저장된 백업을 실패로 알리지 않습니다.
    if (s.kind === 'close' || s.kind === 'periodic') await removeFiles(path.dirname(s.file), (names) => backupsToPrune(names, path.basename(s.file))).catch(() => undefined);
    return s.file;
  });

  /**
   * 렌더러에 백업 내용을 요청하고 백업 폴더에 기록합니다. 끝날 때까지 기다리며(큰 데이터는 오래 걸릴 수 있음),
   * 화면에는 렌더러가 "백업 중" 안내를 띄웁니다. 사용자가 [백업 없이 종료]를 누르거나 화면이 죽으면 기다리지 않습니다.
   * 반환값: true = 종료해도 됨, false = 백업이 실패했고 사용자가 종료를 취소함.
   */
  function runAutoBackup(win, discardUnsaved = false) {
    return new Promise((resolve) => {
      // 화면이 이미 죽어 있으면 응답도, render-process-gone 알림도 오지 않아 제한 시간(5분)까지 닫히지 않습니다. 데이터는 저장소 파일(ledger.db)에 그대로 있습니다.
      if (win.webContents.isCrashed()) return resolve(true);
      const requestId = `${Date.now()}-${Math.random()}`;
      let done = false;
      const cleanup = () => {
        ipcMain.removeListener('backup:response', onResponse);
        ipcMain.removeListener('backup:skip', onSkip);
        win.webContents.removeListener('render-process-gone', onGone);
        clearTimeout(ceiling);
      };
      const finish = async (payload, abort) => {
        if (done) return;
        done = true;
        cleanup();
        if (abort) {
          await abortAutoSession();
          await writeStatus({ ok: false, at: new Date().toISOString(), error: abort });
          return resolve(true);
        }
        if (!payload) return resolve(true); // 비활성 또는 변경 없음
        // 화면에 저장하지 않은 입력(헌금 입력 등)이 있음: 닫을지 묻고, 버리고 닫으면 백업을 다시 요청합니다.
        if (payload.unsaved === true) {
          const r = await dialog.showMessageBox(win, {
            type: 'warning',
            buttons: ['닫지 않기', '입력 버리고 닫기'],
            defaultId: 0,
            cancelId: 0,
            message: '저장하지 않은 입력이 있습니다.',
            detail: '닫으면 저장하지 않은 입력이 사라집니다. [닫지 않기]를 누른 뒤 [저장]하세요.',
          });
          if (r.response === 0 || win.isDestroyed()) {
            if (!win.isDestroyed()) win.webContents.send('backup:cancelled');
            return resolve(false);
          }
          return resolve(runAutoBackup(win, true));
        }
        // 백업 파일 확인·복원 중: 반쯤 복원된 채 닫히지 않도록 안내만 하고 닫지 않습니다(자동 백업 상태도 남기지 않음).
        if (payload.blocked === true) {
          await dialog.showMessageBox(win, { type: 'info', buttons: ['확인'], message: '백업을 복원하고 있습니다.', detail: '끝날 때까지 기다린 뒤 닫아 주세요.' });
          if (!win.isDestroyed()) win.webContents.send('backup:cancelled');
          return resolve(false);
        }
        try {
          if (typeof payload.file !== 'string') throw new Error(payload.error || '잘못된 백업 내용');
          await writeStatus({ ok: true, at: new Date().toISOString(), file: payload.file });
        } catch (err) {
          await abortAutoSession();
          const msg = String(err && err.message ? err.message : err);
          await writeStatus({ ok: false, at: new Date().toISOString(), error: msg });
          // 백업이 실패했는데 그냥 닫으면 데이터를 지킬 기회를 잃으므로 사용자에게 묻습니다.
          const r = await dialog.showMessageBox(win, {
            type: 'warning',
            buttons: ['그래도 종료', '종료 취소'],
            defaultId: 1,
            cancelId: 1,
            message: '자동 백업에 실패했습니다.',
            detail: `${msg}

백업 폴더(설정 정보 > 자동 백업)를 확인하세요. 데이터는 앱 안에 그대로 있습니다. 종료를 취소하면 앱을 계속 쓸 수 있습니다.`,
          });
          if (r.response === 1) {
            if (!win.isDestroyed()) win.webContents.send('backup:cancelled');
            return resolve(false);
          }
        }
        resolve(true);
      };
      const onResponse = (event, id, payload) => {
        if (event.sender !== win.webContents || id !== requestId) return;
        void finish(payload, null);
      };
      const onSkip = (event) => {
        if (event.sender === win.webContents) void finish(null, '사용자가 백업 없이 종료함');
      };
      const onGone = () => void finish(null, '화면이 종료되어 백업하지 못함');
      ipcMain.on('backup:response', onResponse);
      ipcMain.on('backup:skip', onSkip);
      win.webContents.once('render-process-gone', onGone);
      // 정말 멈춘 경우만 막기 위한 상한(정상적인 큰 백업은 이보다 훨씬 먼저 끝남)
      const ceiling = setTimeout(() => void finish(null, `백업 응답 시간 초과(${timeoutMs / 1000}초)`), timeoutMs);
      win.webContents.send('backup:request', requestId, { discardUnsaved });
    });
  }

  // 화면이 선택한 백업 파일 경로: 정규화한 뒤 드라이브 문자 경로만 읽는다. UNC(\\서버\공유, \/서버/공유 같은 혼합 구분자)·장치 경로는 막는다(원격 인증 정보가 나가는 것을 막음)
  // 전체 복원: 화면은 경로를 모르고 표식('auto:' + 종료 백업 파일 이름)만 주고받습니다(화면이 임의 경로를 넘기지 못하게). 이름 형식이 맞을 때만 백업 폴더 안의 파일로 봅니다.
  const AUTO_PREFIX = 'auto:';
  const backupFilePath = (file) => {
    if (typeof file === 'string' && file.startsWith(AUTO_PREFIX)) {
      const name = file.slice(AUTO_PREFIX.length);
      return isFullBackup(name) ? path.join(defaultBackupDir(), name) : null;
    }
    if (typeof file !== 'string' || !/\.(json|gz|slbk)$/i.test(file)) return null;
    const resolved = path.resolve(file);
    return /^[A-Za-z]:[\\/]/.test(resolved) ? resolved : null;
  };
  // 검증 실패 문구만 그대로 보내고, 파일 시스템 오류(경로가 섞인 메시지)는 고정 문구로 바꾼다
  const verifyMessage = (err) => {
    const msg = err instanceof Error ? err.message : '';
    return msg.startsWith('백업 파일 검증 실패') ? msg : '백업 파일을 읽을 수 없습니다.';
  };
  // 백업 파일 종류: plain(예전 일반 파일) · pc(이 PC의 자동 백업, otherPc면 열 수 없음) · password(암호가 필요한 직접 백업). 읽을 수 없는 경로면 null
  handle('backup:inspect-file', async (_event, file) => {
    const p = backupFilePath(file);
    if (!p) return null;
    try {
      if (!isEncryptedFile(p)) return { kind: 'plain' };
      const fd = await fs.open(p, 'r');
      const head = Buffer.alloc(26);
      const { bytesRead } = await fd.read(head, 0, head.length, 0).finally(() => fd.close());
      const h = parseHeader(head.subarray(0, bytesRead));
      if (!h) return { error: '백업 파일 검증 실패: 내용이 잘렸습니다.' };
      if (h.mode === 'password') return { kind: 'password' };
      return (await pcKeyFor(h.keyId)) ? { kind: 'pc' } : { kind: 'pc', error: OTHER_PC };
    } catch (err) {
      return { error: verifyMessage(err) };
    }
  });
  // 복원할 백업 파일의 체크섬 확인(내장 SHA-256이라 화면 쪽 계산보다 훨씬 빠름). ''=통과, 문구=실패, null=확인하지 않음
  handle('backup:verify-file', async (_event, file, password) => {
    const p = backupFilePath(file);
    if (!p) return null;
    try {
      await verifyBackupFile(p, keyForFile(password));
      return '';
    } catch (err) {
      return verifyMessage(err);
    }
  });
  // 풀린 백업 읽기(electron/backupReader.cjs, 관리자만). roleIs는 아래에서 만들어지므로 부를 때 찾습니다.
  const backupReaders = createBackupReaders({ roleIs: (...roles) => roleIs(...roles), notAllowed: notAllowed, resolvePath: backupFilePath, keyForFile, verifyMessage });
  handle('backup:open-reader', backupReaders.open);
  handle('backup:read', backupReaders.read);
  handle('backup:close-reader', backupReaders.close);
  // 전체 복원용: 백업 폴더에 보관 중인 종료 전체 백업, 최근 것부터
  // 폴더가 아직 없으면 '없음', 다른 실패(권한 등)는 화면이 '확인하지 못함'으로 알리도록 그대로 던집니다.
  handle('backup:list-auto', async () => {
    const names = await fs.readdir(defaultBackupDir()).catch((err) => {
      if (err.code === 'ENOENT') return [];
      throw err;
    });
    return fullBackups(names).map((name) => ({ path: AUTO_PREFIX + name, name }));
  });
  handle('backup:get-status', async () => {
    try {
      return JSON.parse(await fs.readFile(statusFile(), 'utf8'));
    } catch {
      return null;
    }
  });
  handle('backup:ack-status', async () => {
    await fs.unlink(statusFile()).catch(() => undefined);
  });

  return { runAutoBackup };
}

module.exports = { registerBackupIpc };
