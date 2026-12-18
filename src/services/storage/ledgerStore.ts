// 장부 저장소의 SQL 코드(동기). 같은 코드를 세 곳이 씁니다:
//  - PC앱: main 프로세스가 파일 전체를 암호화한 SQLite(ledger.db)로(electron/ledgerDb.cjs). 화면은 IPC로 부릅니다.
//  - 시연 웹: 브라우저용 SQLite를 메모리에서(storage/webLedger.ts).
//  - 시험: Node의 SQLite를 메모리에서(src/testSetup.ts).
// main이 이 파일을 형식만 지우고 바로 실행하므로, 실행 때 불러오는 파일은 '.ts'를 붙여 적고 형식만 지워지는 문법만 씁니다(enum·namespace 금지).
import { DEFAULT_SETTINGS, type AuditLog, type Donation } from '../../contexts/types.ts';
import { can, NOT_ALLOWED, type Role } from '../auth/roles.ts';
import { AUDIT_KEY_RE, DONATION_KEY_RE, KEYS } from './keys.ts';

export type SqlValue = string | number | null;

/** SQLite 연결이 해 줄 일(엔진마다 작은 어댑터로 맞춤) */
export interface SqlDb {
  exec(sql: string): void;
  run(sql: string, params?: readonly SqlValue[]): void;
  all<T>(sql: string, params?: readonly SqlValue[]): T[];
  /** fn 전체를 트랜잭션 하나로(던지면 모두 되돌림) */
  tx<T>(fn: () => T): T;
}

/** 행 단위 변경: 넣거나 바꿀 내역과 지울 행의 기본키([날짜, id]). */
export interface RowOps {
  puts: Donation[];
  deletes: [string, string][];
}

/**
 * value가 null이면 키 삭제. 헌금 키(donations_YYYY-MM)는 rowOps가 있으면 그 행만 바꾸고, 없으면 value(목록)로 그 달 전체를 교체합니다.
 * 이력 키(audit_logs_YYYY)는 auditPuts가 있으면 그 해 이력에 덧붙이고, 없으면 value로 그 해 전체를 교체합니다.
 */
export interface Write {
  key: string;
  value: unknown;
  rowOps?: RowOps;
  auditPuts?: AuditLog[];
}

export interface CommitOptions {
  markDirty?: boolean;
  ignoreYearLocks?: boolean;
}

/** 모든 헌금을 지우는 쓰기(storageService.wipeDonationsWrites가 맨 앞에 둠) */
export const CLEAR_DONATIONS_KEY = '__clear_donations__';

/** 구조 버전(PRAGMA user_version). 표를 바꾸면 올리고 openLedger에 옮기는 단계를 더합니다. */
const SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE donations (
  date TEXT NOT NULL, id TEXT NOT NULL, memberId TEXT, donorDisplayName TEXT NOT NULL, familyGroupIdSnapshot TEXT,
  offeringTypeId TEXT NOT NULL, amount INTEGER NOT NULL, memo TEXT, createdAt TEXT NOT NULL,
  PRIMARY KEY (date, id)
) WITHOUT ROWID;
CREATE INDEX donations_id ON donations (id);
CREATE INDEX donations_member ON donations (memberId);
CREATE INDEX donations_type ON donations (offeringTypeId);
CREATE INDEX donations_dup ON donations (date, memberId, offeringTypeId);
CREATE TABLE audits (seq INTEGER PRIMARY KEY AUTOINCREMENT, year TEXT NOT NULL, data TEXT NOT NULL);
CREATE INDEX audits_year ON audits (year, seq);
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
`;

/** 설정 화면 권한이 없어도 바꿀 수 있는 설정(화면 테마·글자 크기·인쇄 색, 변경 내역 확인, 종료 백업 시각) */
const VIEWER_SETTINGS = new Set(['theme', 'fontScale', 'printTheme', 'seenVersion', 'lastBackupAt', 'lastCloseBackupAt']);

const isDataKey = (k: string): boolean => k === KEYS.members || k === KEYS.offeringTypes || DONATION_KEY_RE.test(k) || AUDIT_KEY_RE.test(k);

/** 'YYYY-MM-' 같은 앞부분으로 시작하는 문자열 범위 [from, to) */
const prefixRange = (p: string): [string, string] => [p, p.slice(0, -1) + String.fromCharCode(p.charCodeAt(p.length - 1) + 1)];
const monthRange = (ym: string) => prefixRange(`${ym}-`);

type DonationRow = { date: string; id: string; memberId: string | null; donorDisplayName: string; familyGroupIdSnapshot: string | null; offeringTypeId: string; amount: number; memo: string | null; createdAt: string };

const COLS = 'date, id, memberId, donorDisplayName, familyGroupIdSnapshot, offeringTypeId, amount, memo, createdAt';
const INSERT_DONATION = `INSERT OR REPLACE INTO donations (${COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;

// 표기명·입력 시각은 NOT NULL이지만, 예전 저장소와 백업 검사(validation.isDonation)는 이 두 칸을 확인하지 않았습니다.
// 빠진 예전 행 하나 때문에 옮기기·복원이 멈추지 않도록 빈 문자열로 넣습니다.
const toParams = (d: Donation): SqlValue[] => [d.date, d.id, d.memberId ?? null, d.donorDisplayName ?? '', d.familyGroupIdSnapshot ?? null, d.offeringTypeId, d.amount, d.memo ?? null, d.createdAt ?? ''];

/** 행 → 헌금. 메모가 없던 내역은 memo 칸 없이 돌려줍니다. */
function toDonation(r: DonationRow): Donation {
  const d: Donation = { id: r.id, date: r.date, memberId: r.memberId, donorDisplayName: r.donorDisplayName, familyGroupIdSnapshot: r.familyGroupIdSnapshot, offeringTypeId: r.offeringTypeId, amount: r.amount, createdAt: r.createdAt };
  if (r.memo !== null) d.memo = r.memo;
  return d;
}

export type LedgerStore = ReturnType<typeof createLedgerStore>;

/** 표를 만들거나(빈 DB) 구조 버전을 확인합니다. 더 새로운 앱이 만든 DB면 열지 않습니다. */
function ensureSchema(db: SqlDb): void {
  const version = db.all<{ user_version: number }>('PRAGMA user_version')[0]?.user_version ?? 0;
  if (version > SCHEMA_VERSION) {
    throw Object.assign(new Error('이 데이터는 더 새로운 버전의 앱에서 만들어졌습니다. 앱을 최신 버전으로 업데이트한 뒤 다시 실행하세요.'), { code: 'LEDGER_TOO_NEW' });
  }
  if (version === 0) {
    db.tx(() => {
      db.exec(SCHEMA);
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    });
  }
}

export function createLedgerStore(db: SqlDb) {
  ensureSchema(db);
  const one = <T>(sql: string, params?: readonly SqlValue[]): T | undefined => db.all<T>(sql, params)[0];

  const getKv = (key: string): unknown => {
    const row = one<{ value: string }>('SELECT value FROM kv WHERE key = ?', [key]);
    return row ? JSON.parse(row.value) : null;
  };
  const putKv = (key: string, value: unknown): void => {
    if (value === null || value === undefined) db.run('DELETE FROM kv WHERE key = ?', [key]);
    else db.run('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)', [key, JSON.stringify(value)]);
  };

  const readAuditYear = (year: string): AuditLog[] | null => {
    const rows = db.all<{ data: string }>('SELECT data FROM audits WHERE year = ? ORDER BY seq', [year]);
    return rows.length ? rows.map((r) => JSON.parse(r.data) as AuditLog) : null;
  };

  /** 키 하나. 이력 키(audit_logs_YYYY)는 그 해 이력을 기록 순서대로 모은 배열입니다. 없으면 null */
  const getItem = (key: string): unknown => {
    const year = AUDIT_KEY_RE.exec(key)?.[1];
    return year ? readAuditYear(year) : getKv(key);
  };

  const insertDonations = (list: readonly Donation[]): void => {
    for (const d of list) db.run(INSERT_DONATION, toParams(d));
  };
  const insertAudits = (year: string, list: readonly AuditLog[]): void => {
    for (const l of list) db.run('INSERT INTO audits (year, data) VALUES (?, ?)', [year, JSON.stringify(l)]);
  };

  /** 행의 날짜가 키의 달(ym)에 속하는지. 연도 잠금은 키로 확인하므로, 다른 달 날짜를 섞은 쓰기는 거절합니다. */
  const inMonth = (ym: string, dates: readonly string[]): void => {
    if (dates.some((d) => typeof d !== 'string' || !d.startsWith(`${ym}-`))) throw new Error('헌금 날짜가 저장할 달과 맞지 않습니다.');
  };

  /** 쓰기 목록 적용(트랜잭션 안에서). 헌금·이력 키는 주어진 순서대로, 나머지 키는 같은 키의 마지막 쓰기만 적용합니다. */
  function applyWrites(writes: readonly Write[]): void {
    const last = new Map<string, unknown>();
    for (const w of writes) {
      const ym = DONATION_KEY_RE.exec(w.key)?.[1];
      const year = AUDIT_KEY_RE.exec(w.key)?.[1];
      if (w.key === CLEAR_DONATIONS_KEY) db.run('DELETE FROM donations');
      else if (ym && w.rowOps) {
        inMonth(ym, [...w.rowOps.deletes.map(([date]) => date), ...w.rowOps.puts.map((d) => d.date)]);
        for (const [date, id] of w.rowOps.deletes) db.run('DELETE FROM donations WHERE date = ? AND id = ?', [date, id]);
        insertDonations(w.rowOps.puts);
      } else if (ym) {
        const list = (w.value as Donation[] | null) ?? [];
        inMonth(ym, list.map((d) => d.date));
        db.run('DELETE FROM donations WHERE date >= ? AND date < ?', monthRange(ym));
        insertDonations(list);
      } else if (year) {
        if (!w.auditPuts) db.run('DELETE FROM audits WHERE year = ?', [year]);
        insertAudits(year, w.auditPuts ?? (w.value as AuditLog[] | null) ?? []);
      } else last.set(w.key, w.value);
    }
    for (const [key, value] of last) putKv(key, value);
  }

  const yearsOf = (writes: readonly Write[], withAudits: boolean): Set<string> =>
    new Set(writes.flatMap((w) => DONATION_KEY_RE.exec(w.key)?.[1].slice(0, 4) ?? (withAudits ? AUDIT_KEY_RE.exec(w.key)?.[1] : undefined) ?? []));

  /**
   * 쓰기 목록을 트랜잭션 하나로 저장합니다. 저장하는 쪽의 역할(role)과 연도 잠금을 여기서 확인합니다(PC앱은 main이 로그인 정보로 role을 채움).
   * - 헌금·성도·종류·이력을 바꾸는 쓰기는 입력/편집 권한이 있는 역할만.
   * - ignoreYearLocks(복원·초기화·시연)는 관리자만. 그 밖에는 잠긴 연도의 헌금 쓰기를 모두 거절합니다.
   * - 데이터가 바뀌면 '마지막 백업 이후 변경' 표시와 바뀐 연도 목록을 함께 씁니다.
   * 돌려주는 keys는 실제로 바뀐 키(다른 창 알림용)입니다.
   */
  function commit(writes: readonly Write[], opts: CommitOptions, role: Role | null): { keys: string[] } {
    return db.tx(() => {
      const touchesData = writes.some((w) => isDataKey(w.key) || w.key === CLEAR_DONATIONS_KEY);
      if (touchesData && !can(role, 'donation:write') && !can(role, 'catalog:edit')) throw new Error(NOT_ALLOWED);
      // 헌금 전체 지우기·한 해 이력 통째 교체는 복원·초기화·시연(관리자, ignoreYearLocks)에서만. 평소 이력은 덧붙이기만 합니다.
      const bulk = writes.some((w) => w.key === CLEAR_DONATIONS_KEY || (AUDIT_KEY_RE.test(w.key) && !w.auditPuts));
      if (bulk && !opts.ignoreYearLocks) throw new Error(NOT_ALLOWED);
      // 설정 화면 권한이 없는 역할(열람자)은 설정 중 화면 표시·변경 내역 확인·백업 시각만 쓸 수 있고, 그 밖의 키는 쓰지 못합니다.
      if (!can(role, 'settings:full')) {
        if (writes.some((w) => !isDataKey(w.key) && w.key !== KEYS.settings)) throw new Error(NOT_ALLOWED);
        const next = writes.findLast((w) => w.key === KEYS.settings);
        if (next) {
          // 화면은 기본값을 채운 설정 전체를 쓰므로, 기본값을 채운 것끼리 비교합니다.
          const before: Record<string, unknown> = { ...DEFAULT_SETTINGS, ...(getKv(KEYS.settings) as object | null) };
          const after: Record<string, unknown> = { ...DEFAULT_SETTINGS, ...(next.value as object | null) };
          const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
          if (changed.some((k) => !VIEWER_SETTINGS.has(k))) throw new Error(NOT_ALLOWED);
        }
      }
      // 연도 잠금 목록: 잠그기는 year:lock, 풀기는 year:unlock 권한이 있어야 바꿀 수 있습니다.
      const lockedOf = (v: unknown): string[] => ((v as { lockedYears?: string[] } | null)?.lockedYears) ?? [];
      const nextSettings = writes.findLast((w) => w.key === KEYS.settings);
      if (nextSettings) {
        const before = lockedOf(getKv(KEYS.settings));
        const after = lockedOf(nextSettings.value);
        if (after.some((y) => !before.includes(y)) && !can(role, 'year:lock')) throw new Error(NOT_ALLOWED);
        if (before.some((y) => !after.includes(y)) && !can(role, 'year:unlock')) throw new Error(NOT_ALLOWED);
      }
      if (opts.ignoreYearLocks) {
        if (role !== 'admin') throw new Error(NOT_ALLOWED);
      } else {
        const locked = lockedOf(getKv(KEYS.settings));
        const hit = [...yearsOf(writes, false)].find((y) => locked.includes(y));
        if (hit) throw new Error(`${hit}년은 잠겨 있어 입력·수정·삭제할 수 없습니다. 관리자가 [설정 정보]에서 잠금을 풀 수 있습니다.`);
      }
      const all = [...writes];
      if (all.length > 0 && (opts.markDirty ?? true) && writes.some((w) => isDataKey(w.key))) {
        if (getKv(KEYS.dirty) !== true) all.push({ key: KEYS.dirty, value: true });
        const touched = yearsOf(writes, true);
        if (touched.size) {
          for (const key of [KEYS.dirtyYears, KEYS.manualDirtyYears]) {
            const cur = (getKv(key) as string[] | null) ?? [];
            if ([...touched].some((y) => !cur.includes(y))) all.push({ key, value: [...new Set([...cur, ...touched])].sort() });
          }
        }
      }
      applyWrites(all);
      return { keys: all.map((w) => w.key).filter((k) => k !== CLEAR_DONATIONS_KEY) };
    });
  }

  const selectDonations = (where: string, params: readonly SqlValue[], order = 'date, id'): Donation[] =>
    db.all<DonationRow>(`SELECT ${COLS} FROM donations WHERE ${where} ORDER BY ${order}`, params).map(toDonation);

  /** 헌금이 있는 달 전체(오름차순). 달마다 한 건만 찾고 건너뛰므로 내역 수에 상관없이 빠릅니다. */
  function listDonationMonths(): string[] {
    const out: string[] = [];
    let from = '';
    for (;;) {
      const row = one<{ date: string }>('SELECT date FROM donations WHERE date >= ? ORDER BY date LIMIT 1', [from]);
      if (!row) return out;
      const ym = row.date.slice(0, 7);
      out.push(ym);
      const next = monthRange(ym)[1];
      from = next > row.date ? next : `${row.date}\u0000`; // 어떤 날짜 문자열이어도 앞으로 나아가게
    }
  }

  // 예전 저장소에서 옮겼다는 표시는 kv가 아닌 meta 표에 둡니다(초기화·복원이 kv를 지워도 남아, 다음 로그인에 다시 옮기며 비우는 일이 없게).
  const MARKER = 'migrated_from_indexeddb';
  const migrated = (): boolean => !!one('SELECT 1 FROM meta WHERE key = ?', [MARKER]);

  return {
    getItems: (keys: readonly string[]): unknown[] => keys.map(getItem),
    commit,
    readMonth: (ym: string): Donation[] => selectDonations('date >= ? AND date < ?', monthRange(ym)),
    readDay: (date: string): Donation[] => selectDonations('date = ?', [date]),
    readRow: (date: string, id: string): Donation | null => selectDonations('date = ? AND id = ?', [date, id])[0] ?? null,
    findDonationById: (id: string): Donation | null => selectDonations('id = ?', [id])[0] ?? null,
    /** 성도들의 헌금(memberId 색인). 성도 수가 많아도 묶음으로 나눠 읽습니다. */
    readMemberDonations(memberIds: readonly string[]): Donation[] {
      const out: Donation[] = [];
      for (let i = 0; i < memberIds.length; i += 500) {
        const part = memberIds.slice(i, i + 500);
        out.push(...selectDonations(`memberId IN (${part.map(() => '?').join(',')})`, part, 'memberId, date, id'));
      }
      return out;
    },
    /** ids 중 years 밖(다른 연도)에 있는 행의 기본키(연도 복원이 옮겨진 내역을 두 번 담지 않게) */
    strayRowKeys(ids: readonly string[], years: readonly string[]): [string, string][] {
      const keep = new Set(years);
      const out: [string, string][] = [];
      for (let i = 0; i < ids.length; i += 500) {
        const part = ids.slice(i, i + 500);
        for (const r of db.all<{ date: string; id: string }>(`SELECT date, id FROM donations WHERE id IN (${part.map(() => '?').join(',')})`, part)) {
          if (!keep.has(r.date.slice(0, 4))) out.push([r.date, r.id]);
        }
      }
      return out.sort((a, b) => (a[0] + a[1] < b[0] + b[1] ? -1 : 1));
    },
    countDonationsBetween: (fromYm: string, toYm: string): number =>
      one<{ n: number }>('SELECT COUNT(*) n FROM donations WHERE date >= ? AND date < ?', [monthRange(fromYm)[0], monthRange(toYm)[1]])!.n,
    countDonationsOfType: (offeringTypeId: string): number => one<{ n: number }>('SELECT COUNT(*) n FROM donations WHERE offeringTypeId = ?', [offeringTypeId])!.n,
    listDonationMonths,
    /** id가 prefix로 시작하는 헌금 종류·성도로 만든 헌금이 한 건이라도 있는지(시연 데이터 판정) */
    hasDonationWithPrefix(prefix: string): boolean {
      const range = [prefix, `${prefix}\u{10FFFF}`];
      return !!one('SELECT 1 FROM donations WHERE offeringTypeId >= ? AND offeringTypeId < ? LIMIT 1', range) || !!one('SELECT 1 FROM donations WHERE memberId >= ? AND memberId < ? LIMIT 1', range);
    },
    listAuditYears: (): string[] => db.all<{ year: string }>('SELECT DISTINCT year FROM audits ORDER BY year').map((r) => r.year),
    /** [날짜+성도+헌금 종류]가 같은 기존 내역(무명은 중복 없음) */
    findDuplicateRow: (date: string, memberId: string | null, offeringTypeId: string): Donation | null =>
      memberId === null ? null : (selectDonations('date = ? AND memberId = ? AND offeringTypeId = ?', [date, memberId, offeringTypeId])[0] ?? null),
    /** 데이터 행이 하나라도 있는지(성도 목록·헌금·이력) */
    hasRows(): boolean {
      const members = getKv(KEYS.members);
      return (Array.isArray(members) && members.length > 0) || !!one('SELECT 1 FROM donations LIMIT 1') || !!one('SELECT 1 FROM audits LIMIT 1');
    },
    wipeAll: (): void => db.tx(() => db.exec('DELETE FROM kv; DELETE FROM donations; DELETE FROM audits;')),
    /** '마지막 백업 이후 변경' 표시를 내립니다. full이면 바뀐 연도 목록을 비우고, 아니면 담은 연도(keepYears)를 더해 둡니다. */
    clearDirty(full: boolean, keepYears: readonly string[]): void {
      db.tx(() => {
        putKv(KEYS.dirty, false);
        if (full) putKv(KEYS.dirtyYears, []);
        else if (keepYears.length) putKv(KEYS.dirtyYears, [...new Set([...((getKv(KEYS.dirtyYears) as string[] | null) ?? []), ...keepYears])].sort());
      });
    },
    markDirty: (): void => putKv(KEYS.dirty, true),
    /** 직접 백업에 성공한 연도를 '바뀐 연도'에서 뺍니다. */
    clearManualDirty: (years: readonly string[]): void =>
      db.tx(() => putKv(KEYS.manualDirtyYears, ((getKv(KEYS.manualDirtyYears) as string[] | null) ?? []).filter((y) => !years.includes(y)))),

    // ── 예전 저장소(IndexedDB)에서 옮겨 오기(storage/migrateFromIndexedDb.ts). 다 옮기고 확인한 뒤 표시를 남기며, 표시가 있으면 다시 옮기지 않습니다.
    migrated,
    /** 옮기기 시작: 앞서 중단된 옮기기가 남긴 행을 모두 지웁니다. */
    migrateBegin(): void {
      if (migrated()) throw new Error('이미 옮긴 데이터입니다.');
      db.tx(() => db.exec('DELETE FROM kv; DELETE FROM donations; DELETE FROM audits;'));
    },
    /** 옮기는 쓰기(역할·연도 잠금·변경 표시 없이 그대로) */
    migrateWrite(writes: readonly Write[]): void {
      if (migrated()) throw new Error('이미 옮긴 데이터입니다.');
      db.tx(() => applyWrites(writes));
    },
    /** 옮긴 결과 요약: 달별 건수·금액 합계, 연도별 이력 건수, kv 키 목록 */
    migrateSummary(): { months: Record<string, [number, number]>; audits: Record<string, number>; kvKeys: string[] } {
      const months: Record<string, [number, number]> = {};
      for (const r of db.all<{ ym: string; n: number; s: number }>('SELECT substr(date, 1, 7) ym, COUNT(*) n, SUM(amount) s FROM donations GROUP BY ym')) months[r.ym] = [r.n, r.s];
      const audits: Record<string, number> = {};
      for (const r of db.all<{ year: string; n: number }>('SELECT year, COUNT(*) n FROM audits GROUP BY year')) audits[r.year] = r.n;
      return { months, audits, kvKeys: db.all<{ key: string }>('SELECT key FROM kv ORDER BY key').map((r) => r.key) };
    },
    migrateFinish: (): void => db.run("INSERT OR REPLACE INTO meta (key, value) VALUES (?, 'true')", [MARKER]),
  };
}

/** 저장소가 부를 수 있는 함수 이름(main이 IPC로 받는 이름을 이 목록으로 거릅니다) */
export type LedgerMethod = keyof LedgerStore;

// ── 엔진 어댑터. 엔진 패키지는 쓰는 쪽이 불러와 넘깁니다(이 파일이 불러오면 시연 웹에 Node 전용 모듈이 섞임).

interface BetterStatement {
  run(...params: SqlValue[]): unknown;
  all(...params: SqlValue[]): unknown[];
  reader: boolean;
}
interface BetterDatabase {
  prepare(sql: string): BetterStatement;
  exec(sql: string): unknown;
  transaction(fn: () => unknown): () => unknown;
}

/** better-sqlite3(-multiple-ciphers) 연결 → SqlDb. 같은 문장은 한 번만 준비합니다. */
export function betterSqliteDb(db: BetterDatabase): SqlDb {
  const cache = new Map<string, BetterStatement>();
  const stmt = (sql: string): BetterStatement => {
    let s = cache.get(sql);
    if (!s) cache.set(sql, (s = db.prepare(sql)));
    return s;
  };
  return {
    exec: (sql) => void db.exec(sql),
    run: (sql, params = []) => void stmt(sql).run(...params),
    all: <T>(sql: string, params: readonly SqlValue[] = []) => stmt(sql).all(...params) as T[],
    tx: <T>(fn: () => T) => db.transaction(fn)() as T,
  };
}
