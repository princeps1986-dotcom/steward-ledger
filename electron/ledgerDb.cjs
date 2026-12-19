// 장부 저장소 파일(ledger.db): 파일 전체를 데이터 열쇠(dataKey.cjs)로 암호화한 SQLite입니다(better-sqlite3-multiple-ciphers, SQLCipher 형식).
// 표와 SQL은 화면·시연 웹과 같은 src/services/storage/ledgerStore.ts를 그대로 씁니다. 화면은 IPC(ledger:call)로 부르고, 여기서 역할을 채워 넣습니다.
// 열쇠가 틀리면 SQLite가 파일을 열지 못하고(SQLITE_NOTADB) 내용도 보이지 않습니다. WAL 파일도 함께 암호화됩니다.
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3-multiple-ciphers');
const { betterSqliteDb, createLedgerStore } = require('../src/services/storage/ledgerStore.ts');
const { can, NOT_ALLOWED } = require('../src/services/auth/roles.ts');

const coded = (code, msg) => Object.assign(new Error(msg), { code });

/** 화면이 부를 수 있는 저장소 함수와, 관리자만 부를 수 있는 것 */
const METHODS = new Set([
  'getItems', 'commit', 'readMonth', 'readDay', 'readRow', 'findDonationById', 'readMemberDonations', 'strayRowKeys',
  'countDonationsBetween', 'countDonationsOfType', 'listDonationMonths', 'hasDonationWithPrefix', 'listAuditYears', 'findDuplicateRow',
  'hasRows', 'wipeAll', 'clearDirty', 'markDirty', 'clearManualDirty',
  'migrated', 'migrateBegin', 'migrateWrite', 'migrateSummary', 'migrateFinish',
]);
const ADMIN_ONLY = new Set(['wipeAll']);
/** 직접 백업([백업 파일 저장])을 한 뒤에만 부르는 것. 종료 백업의 clearDirty는 열람자도 하므로 막지 않습니다. */
const BACKUP_ONLY = new Set(['clearManualDirty']);

function createLedgerDb({ dir }) {
  const file = path.join(dir, 'ledger.db');
  let conn = null;
  let store = null;

  /** 열쇠로 파일을 엽니다(없으면 새로 만듦). 열쇠가 틀리면 SQLITE_NOTADB를 던지고 연결은 닫습니다. */
  function openFile(key) {
    const c = new Database(file);
    try {
      c.pragma("cipher='sqlcipher'");
      c.key(key);
      c.prepare('SELECT COUNT(*) FROM sqlite_master').get(); // 열쇠 확인: 틀리면 여기서 SQLITE_NOTADB
      c.pragma('journal_mode = WAL');
      c.pragma('synchronous = FULL'); // 헌금 장부라 커밋마다 디스크에 확실히 씁니다(정전에도 커밋한 것은 남음).
      return c;
    } catch (err) {
      c.close(); // 닫지 않으면 Windows가 파일을 잠가 옮기거나 지울 수 없습니다.
      throw err;
    }
  }

  function open(key) {
    if (store) return;
    const c = openFile(key);
    try {
      store = createLedgerStore(betterSqliteDb(c));
      conn = c;
    } catch (err) {
      c.close();
      throw err;
    }
  }

  function close() {
    if (conn) {
      try {
        conn.pragma('wal_checkpoint(TRUNCATE)');
      } catch {
        /* 닫는 것이 우선 */
      }
      conn.close();
    }
    conn = null;
    store = null;
  }

  /** 이 열쇠로 지금 파일이 열리는지(파일이 없으면 true). 열려 있으면 이미 맞는 열쇠로 연 것입니다. */
  function opensWith(key) {
    if (store) return true;
    if (!fs.existsSync(file)) return true;
    try {
      openFile(key).close();
      return true;
    } catch (err) {
      if (err.code === 'SQLITE_NOTADB') return false;
      throw err;
    }
  }

  /** 열 수 없는 파일을 지우지 않고 이름을 바꿔 남겨 둡니다(-wal·-shm도 함께: 남으면 새 파일에 섞임). */
  function retire(stamp) {
    close();
    for (const suffix of ['', '-wal', '-shm']) {
      const f = file + suffix;
      if (fs.existsSync(f)) fs.renameSync(f, `${f}.${stamp}.old`);
    }
  }

  /** 화면이 부른 저장소 함수 실행. commit의 역할은 화면이 보낸 값이 아니라 로그인 정보(role)로 바꿔 넣습니다. */
  function call(method, args, role) {
    if (!store) throw coded('LEDGER_CLOSED', '저장소가 열려 있지 않습니다. 다시 로그인해 주세요.');
    if (!METHODS.has(method)) throw new Error(`알 수 없는 저장소 작업입니다: ${method}`);
    if (ADMIN_ONLY.has(method) && role !== 'admin') throw new Error(NOT_ALLOWED);
    if (BACKUP_ONLY.has(method) && !can(role, 'backup:create')) throw new Error(NOT_ALLOWED);
    const a = Array.isArray(args) ? [...args] : [];
    if (method === 'commit') a[2] = role;
    return store[method](...a);
  }

  return { file, exists: () => fs.existsSync(file), isOpen: () => !!store, open, close, opensWith, retire, call };
}

module.exports = { createLedgerDb };
