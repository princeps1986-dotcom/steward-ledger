import type { AuditLog, Donation } from '../../contexts/types';
import { currentRole } from '../auth/access';
import { desktop } from '../desktopBridge';
import { CLEAR_DONATIONS_KEY, type CommitOptions, type LedgerMethod, type LedgerStore, type RowOps, type Write } from './ledgerStore';
import { auditKey, donationKey, DONATION_KEY_RE, KEYS } from './keys';
import { toStorageError } from './storageErrors';
import { broadcastChanged } from './tabSyncChannel';

/**
 * 화면이 쓰는 저장소 함수. 실제 저장은 SQLite이고 SQL은 ledgerStore.ts 한 곳에 있습니다.
 *  - PC앱: main 프로세스가 암호화한 SQLite 파일(ledger.db)을 열고, 여기서는 IPC로 부릅니다(electron/ledgerDb.cjs).
 *  - 시연 웹·시험: 같은 SQL을 이 화면 안의 메모리 SQLite로 돌립니다(webLedger.ts · src/testSetup.ts).
 * 헌금은 행 단위(기본키 [날짜, id]), 수정/삭제 이력도 행 단위(연도별)로 저장합니다.
 * 이력 키(audit_logs_YYYY)와 헌금 키(donations_YYYY-MM)는 '그 해 이력'·'그 달의 행'을 가리키는 이름입니다(다른 창 알림·백업 이후 변경 표시).
 * 여러 키를 바꾸는 한 번의 작업(transact)은 SQLite 트랜잭션 하나라, 도중에 앱이 꺼져도 전부 반영되거나 전부 반영되지 않습니다.
 */
export { KEYS, donationKey, auditKey, DONATION_KEY_RE, AUDIT_KEY_RE, monthOfDate, monthsOfYear } from './keys';
export type { RowOps, Write } from './ledgerStore';

type Args<M extends LedgerMethod> = Parameters<LedgerStore[M]>;
type Result<M extends LedgerMethod> = ReturnType<LedgerStore[M]>;
/** 저장소 함수를 부르는 길(PC앱은 IPC, 시연 웹·시험은 이 화면 안의 SQLite) */
export type LedgerBackend = <M extends LedgerMethod>(method: M, ...args: Args<M>) => Promise<Result<M>>;

/** 이 화면 안에서 바로 도는 저장소를 길로(시연 웹·시험) */
export const localBackend =
  (store: LedgerStore): LedgerBackend =>
  async (method, ...args) =>
    (store[method] as (...a: unknown[]) => never)(...args);

/** PC앱: main의 암호화 SQLite를 IPC로. main이 돌려준 오류는 code(SQLITE_FULL 등)를 붙여 다시 던집니다. */
const ipcBackend: LedgerBackend = async (method, ...args) => {
  const r = await desktop()!.ledgerCall(method, args);
  if ('error' in r) throw Object.assign(new Error(r.error), { code: r.code });
  return r.value as never;
};

let backend: LedgerBackend | null = null;
/** 저장소 길을 정합니다(시험 준비·시연 웹 시작). */
export function setLedgerBackend(b: LedgerBackend | null): void {
  backend = b;
}
/** 저장소 함수를 바로 부릅니다(예전 저장소 옮기기 등 이 파일에 감싼 함수가 없는 것). 오류는 한글 안내로 바뀝니다. */
export const callLedger: LedgerBackend = (method, ...args) => {
  if (!backend) return Promise.reject(new Error('저장소가 아직 열리지 않았습니다.'));
  return backend(method, ...args).catch((e: unknown) => Promise.reject(toStorageError(e)));
};
const call = callLedger;

/**
 * 앱 시작 때 저장소 길을 정합니다. PC앱은 IPC(실제로 여는 일은 로그인 뒤 prepareData가 main에 맡김),
 * 브라우저(시연 웹)는 메모리 SQLite를 띄웁니다. 시험처럼 이미 정해져 있으면 그대로 둡니다.
 */
export async function openStorage(): Promise<void> {
  if (backend) return;
  if (desktop()) {
    backend = ipcBackend;
    return;
  }
  try {
    const { openWebLedger } = await import('./webLedger');
    backend = localBackend(await openWebLedger());
  } catch (e) {
    throw toStorageError(e);
  }
}

/** 그 해 이력에 몇 건만 덧붙입니다(저장·수정·삭제·복구하기). 그 해 전체를 다시 쓰지 않습니다. */
export const auditAppend = (year: string, logs: AuditLog[]): Write => ({ key: auditKey(year), value: null, auditPuts: logs });

/** 그 달 전체를 이 목록으로 교체합니다(비면 그 달의 내역을 모두 지움). 복원처럼 달 전체를 바꿀 때만 쓰세요. */
export const monthWrite = (ym: string, list: Donation[]): Write => ({ key: donationKey(ym), value: list.length ? list : null });

/** 모든 헌금 내역을 지우는 쓰기 목록: 저장소를 통째로 비우고, 다른 창 알림·변경 표시를 위한 달별 빈 쓰기를 덧붙입니다. */
export async function wipeDonationsWrites(): Promise<Write[]> {
  return [{ key: CLEAR_DONATIONS_KEY, value: null }, ...(await listDonationMonths()).map((ym) => monthWrite(ym, []))];
}

/** 그 달의 행만 바꿉니다(저장·수정·삭제). */
export const rowWrite = (ym: string, ops: RowOps): Write => ({ key: donationKey(ym), value: null, rowOps: ops });

type Reader = <T>(key: string) => Promise<T | null>;

/** 키 하나 읽기(없으면 null). 이력 키(audit_logs_YYYY)는 그 해 이력을 기록 순서대로 모은 배열입니다. */
export const getItem = async <T>(key: string): Promise<T | null> => ((await call('getItems', [key]))[0] as T | null) ?? null;

/** 여러 키를 한 번에 읽습니다(결과는 keys와 같은 순서, 없으면 null). */
export const getMany = async <T>(keys: string[]): Promise<(T | null)[]> => (await call('getItems', keys)).map((v) => (v as T | null) ?? null);

/**
 * 내역이 달을 넘어 옮겨졌거나(날짜 수정·복구하기) 달 전체가 교체된(복원) 커밋의 누적 횟수.
 * 달마다 따로 읽는 주기 백업이 읽는 도중 이런 커밋이 있었는지 알아내, 옮겨진 내역이 두 번 담기거나 빠지지 않게 다시 읽도록 합니다.
 */
let structuralCommits = 0;
export const structuralCommitCount = (): number => structuralCommits;
/** 헌금·이력·성도·헌금 종류를 바꾼 커밋의 누적 횟수 */
let dataCommits = 0;
export const dataCommitCount = (): number => dataCommits;

const isDataKey = (k: string): boolean => k === KEYS.members || k === KEYS.offeringTypes || DONATION_KEY_RE.test(k) || /^audit_logs_\d{4}$/.test(k);

function movesAcrossMonths(writes: Write[]): boolean {
  const deleted = new Map<string, string>(); // id → 지운 달
  const put = new Map<string, string>(); // id → 넣은 달
  for (const w of writes) {
    const ym = DONATION_KEY_RE.exec(w.key)?.[1];
    if (!ym) continue;
    if (!w.rowOps) return true; // 달 전체 교체
    for (const [, id] of w.rowOps.deletes) deleted.set(id, ym);
    for (const p of w.rowOps.puts) put.set(p.id, ym);
  }
  for (const [id, ym] of deleted) if (put.has(id) && put.get(id) !== ym) return true;
  return false;
}

// 한 번에 하나씩 커밋합니다(앞 작업이 끝난 뒤의 최신 값을 읽도록 하고, 다른 창 알림 순서를 유지).
// 저장소에 쓰는 곳은 이 화면 하나뿐이라(창 하나·앱 하나), 이 줄 세우기가 build의 읽기와 커밋 사이에 다른 쓰기가 끼지 않게 합니다.
let queue: Promise<unknown> = Promise.resolve();
function serialize<T>(fn: () => Promise<T>): Promise<T> {
  const p = queue.then(fn, fn);
  queue = p.catch(() => undefined);
  return p;
}

/**
 * 최신 저장 값을 읽어 쓰기 목록을 만들고 트랜잭션 하나로 커밋합니다. build 안에서는 read와 이 파일의 읽기 함수만 기다리세요.
 * 연도 잠금·역할 확인·'마지막 백업 이후 변경' 표시는 저장소가 커밋 트랜잭션 안에서 합니다(ledgerStore.commit, PC앱은 main이 로그인 정보로 역할 확인).
 * 저장 공간 부족 같은 저장소 오류는 한글 안내(StorageError)로 바뀌고, build가 던진 업무 규칙 오류는 그대로 전달됩니다.
 */
export function transact<R>(build: (read: Reader) => Promise<{ writes: Write[]; result: R }>, opts: CommitOptions = {}): Promise<{ writes: Write[]; result: R }> {
  return serialize(async () => {
    const { writes, result } = await build(getItem);
    if (writes.length === 0) return { writes, result };
    const { keys } = await call('commit', writes, opts, currentRole());
    if (movesAcrossMonths(writes)) structuralCommits++;
    if (keys.some(isDataKey)) dataCommits++;
    if (keys.length > 0) broadcastChanged(keys);
    return { writes, result };
  });
}

const byEntryOrder = (a: Donation, b: Donation): number =>
  a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/**
 * 한 달치를 읽을 때 같은 값의 문자열(성도 번호·헌금 종류·날짜·표기명)을 한 개로 합쳐 메모리를 줄입니다.
 * 저장소는 행마다 문자열을 새로 만들어 주므로, 합치지 않으면 같은 값이 수만 번 따로 메모리를 차지합니다.
 */
export function internDonations(rows: Donation[]): Donation[] {
  const pool = new Map<string, string>();
  const one = (v: string): string => {
    const hit = pool.get(v);
    if (hit !== undefined) return hit;
    pool.set(v, v);
    return v;
  };
  for (const r of rows) {
    r.date = one(r.date);
    r.offeringTypeId = one(r.offeringTypeId);
    r.donorDisplayName = one(r.donorDisplayName);
    if (r.memberId) r.memberId = one(r.memberId);
  }
  return rows;
}

/** 한 달('YYYY-MM')의 헌금을 입력한 순서(만든 시각)대로 읽습니다. */
export async function readMonth(ym: string): Promise<Donation[]> {
  return internDonations(await call('readMonth', ym)).sort(byEntryOrder);
}

/** 하루('YYYY-MM-DD')의 헌금만 읽습니다. */
export const readDay = (date: string): Promise<Donation[]> => call('readDay', date);

/** 기본키([날짜, id])로 한 건 읽기(없으면 null) */
export const readRow = (date: string, id: string): Promise<Donation | null> => call('readRow', date, id);

/** id만 아는 한 건 찾기(날짜가 바뀌었을 수 있을 때, id 색인) */
export const findDonationById = (id: string): Promise<Donation | null> => call('findDonationById', id);

/** 성도들의 헌금을 memberId 색인으로 읽습니다. keep을 주면 그 조건에 맞는 행만 돌려줍니다(없으면 모든 연도). */
export async function readMemberDonations(memberIds: readonly string[], keep?: (row: Pick<Donation, 'date'>) => boolean): Promise<Donation[]> {
  if (!memberIds.length) return [];
  const rows = await call('readMemberDonations', [...memberIds]);
  return keep ? rows.filter(keep) : rows;
}

/**
 * 연도 복원용: ids 중 years 밖(다른 연도)에 남아 있는 행을 지우는 쓰기 목록. 백업 뒤 날짜를 다른 연도로 옮긴 내역이
 * 복원으로 원래 연도에 다시 생겨 두 번 집계되지 않게 합니다.
 */
export async function strayRowWrites(ids: ReadonlySet<string>, years: ReadonlySet<string>): Promise<Write[]> {
  if (ids.size === 0) return [];
  const byMonth = new Map<string, [string, string][]>();
  for (const [date, id] of await call('strayRowKeys', [...ids], [...years])) {
    const ym = date.slice(0, 7);
    if (!byMonth.has(ym)) byMonth.set(ym, []);
    byMonth.get(ym)!.push([date, id]);
  }
  return [...byMonth].map(([ym, deletes]) => rowWrite(ym, { puts: [], deletes }));
}

/** 그 연도의 헌금 건수 */
export const countYearDonations = (year: string): Promise<number> => call('countDonationsBetween', `${year}-01`, `${year}-12`);

/** 달 범위('YYYY-MM' ~ 'YYYY-MM', 양 끝 포함)의 헌금 건수 */
export const countDonationsBetween = (fromYm: string, toYm: string): Promise<number> => call('countDonationsBetween', fromYm, toYm);

/** 헌금 종류를 쓰는 내역 수 */
export const countDonationsOfType = (offeringTypeId: string): Promise<number> => call('countDonationsOfType', offeringTypeId);

/** 헌금이 있는 달 전체('YYYY-MM', 오름차순) */
export const listDonationMonths = (): Promise<string[]> => call('listDonationMonths');

/** id가 prefix로 시작하는 성도·헌금 종류로 만든 헌금이 한 건이라도 있는지(시연 데이터 판정) */
export const hasDonationWithPrefix = (prefix: string): Promise<boolean> => call('hasDonationWithPrefix', prefix);

export async function listDonationYears(): Promise<string[]> {
  return [...new Set((await listDonationMonths()).map((m) => m.slice(0, 4)))].sort();
}

/** 수정/삭제 이력이 있는 연도 키 전체(audit_logs_YYYY) */
export async function listAuditKeys(): Promise<string[]> {
  return (await call('listAuditYears')).map(auditKey);
}

export async function isDirtySinceBackup(): Promise<boolean> {
  return (await getItem<boolean>(KEYS.dirty)) === true;
}

/** 마지막 전체 백업 이후 헌금·이력이 바뀐 연도(오름차순). []는 연도 변경 없음, null은 알 수 없음(전체 백업 기록 전). */
export async function dirtyYearsSinceFullBackup(): Promise<string[] | null> {
  return getItem<string[]>(KEYS.dirtyYears);
}

/**
 * '마지막 백업 이후 변경' 표시를 내립니다. full이면(모든 연도를 담은 백업) 바뀐 연도 목록을 []로 비웁니다.
 * 일부 연도만 담는 주기 백업은 목록을 남겨(담은 연도 keepYears를 더해), 다음 주기 백업과 종료 백업이 마지막 전체 백업 이후 변경을 놓치지 않게 합니다.
 */
export async function clearDirty(full = true, keepYears: readonly string[] = []): Promise<void> {
  await serialize(() => call('clearDirty', full, [...keepYears]));
}

/** 직접 백업한 뒤 바뀐 연도 */
export const manualDirtyYears = async (): Promise<string[]> => (await getItem<string[]>(KEYS.manualDirtyYears)) ?? [];

/** 직접 백업에 성공한 연도를 '바뀐 연도'에서 뺍니다. since(읽기 전의 dataCommitCount) 뒤에 저장된 것이 있으면 파일에 안 담겼을 수 있어 그대로 둡니다. */
export async function clearManualDirty(years: readonly string[], since: number): Promise<void> {
  await serialize(async () => {
    if (dataCommits !== since) return;
    await call('clearManualDirty', [...years]);
    broadcastChanged([KEYS.manualDirtyYears]);
  });
}

/** 백업에 실패했을 때 '마지막 백업 이후 변경됨' 표시를 복구합니다. */
export async function markDirty(): Promise<void> {
  await serialize(() => call('markDirty'));
}

/** [날짜+성도+헌금 종류]가 같은 기존 내역(무명은 중복 없음) */
export const findDuplicateRow = async (d: Pick<Donation, 'date' | 'memberId' | 'offeringTypeId'>): Promise<Donation | undefined> =>
  (await call('findDuplicateRow', d.date, d.memberId, d.offeringTypeId)) ?? undefined;

/** 저장소에 데이터 행이 있는지(성도 목록·헌금·이력 중 하나라도) */
export const storageHasRows = (): Promise<boolean> => call('hasRows');

/** 저장된 모든 데이터를 지웁니다(시험·시연 웹에서만. PC앱에서 새로 시작은 main이 파일째 바꿈). */
export const wipeAllStorage = (): Promise<void> => serialize(() => call('wipeAll'));
