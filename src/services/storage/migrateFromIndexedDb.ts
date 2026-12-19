// 예전 저장소(IndexedDB, 건별 암호화)의 데이터를 새 저장소(SQLite)로 한 번 옮깁니다(PC앱, 로그인 직후 prepareData).
// 순서: 새 저장소 비우기 → 설정·성도·종류(kv) → 헌금(달마다) → 이력(해마다) → 달별 건수·금액 합계와 이력·키 수를 원본과 비교 → 맞으면 완료 표시.
// 완료 표시가 커밋 지점입니다. 도중에 꺼지거나 비교가 틀리면 표시가 없으므로 다음 로그인 때 처음부터 다시 옮깁니다(원본은 그대로).
// 원본은 옮긴 뒤 자동 백업을 하나 만든 다음에야 지웁니다(retireLegacyStorage).
// shortcut: 예전 저장소(IndexedDB)에서 옮길 때만 씁니다(migrateFromIndexedDb.ts). 모든 PC가 SQLite 저장소 버전으로 바뀐 뒤 이 파일·dexie·fake-indexeddb를 지웁니다.
import Dexie from 'dexie';
import type { AuditLog, Donation } from '../../contexts/types';
import { decryptJson, keyFromBase64, setDataKey } from './cipher';
import { db, type AuditRow, type Sealable } from './db';
import { auditKey, donationKey, KEYS } from './keys';
import type { LedgerBackend } from './storageService';

const LEGACY_NAME = 'church-offering-ledger';

type Secret = Pick<Donation, 'amount' | 'donorDisplayName' | 'memo'>;

async function openDonations(rows: (Donation & Sealable)[]): Promise<Donation[]> {
  return Promise.all(rows.map(async ({ enc, ...open }) => (enc ? ({ ...open, ...(await decryptJson<Secret>(enc, `d:${open.id}`)) } as Donation) : (open as Donation))));
}

async function openAudits(rows: AuditRow[]): Promise<AuditLog[]> {
  return Promise.all(
    rows.map(async ({ enc, year: _y, seq: _s, ...open }) => (enc ? ({ ...open, ...(await decryptJson<Partial<AuditLog>>(enc, `a:${open.id}`)) } as AuditLog) : (open as AuditLog))),
  );
}

const openKv = async (key: string, v: unknown): Promise<unknown> =>
  key === KEYS.members && v && !Array.isArray(v) && (v as Sealable).enc ? decryptJson((v as { enc: Uint8Array }).enc, 'members') : v;

/** 예전 저장소가 이 PC에 있는지(열어 보지 않고) */
export const legacyStorageExists = (): Promise<boolean> => Dexie.exists(LEGACY_NAME);

/** 예전 저장소에 데이터 행이 있는지(열쇠 없이 확인: 성도 목록·헌금·이력) */
export async function legacyHasRows(): Promise<boolean> {
  if (!(await legacyStorageExists())) return false;
  await db.open(); // Dexie 4는 close() 뒤 자동으로 다시 열지 않음
  const members = await db.kv.get(KEYS.members);
  const has = (Array.isArray(members) ? members.length > 0 : !!members) || (await db.donations.count()) > 0 || (await db.audits.count()) > 0;
  db.close();
  return has;
}

/** 예전 저장소를 지웁니다(옮긴 뒤 백업이 있을 때, 또는 열쇠를 잃어 새로 시작할 때). */
export async function deleteLegacyStorage(): Promise<void> {
  db.close();
  await Dexie.delete(LEGACY_NAME);
}

/** 헌금이 있는 달 전체(예전 저장소, 기본키를 건너뛰며 달마다 한 건만 봄) */
async function legacyMonths(): Promise<string[]> {
  const out: string[] = [];
  let from: [string, unknown] = ['', Dexie.minKey];
  for (;;) {
    const row = await db.donations.where('[date+id]').aboveOrEqual(from as never).first();
    if (!row) return out;
    const ym = row.date.slice(0, 7);
    out.push(ym);
    const next = `${ym}-\uffff`;
    from = [next > row.date ? next : `${row.date}\u0000`, Dexie.minKey];
  }
}

const monthRows = (ym: string) => db.donations.where('[date+id]').between([`${ym}-`, Dexie.minKey], [`${ym}-\uffff`, Dexie.maxKey], true, true).toArray();

export const LEGACY_KEY_MISMATCH = '데이터 열쇠가 예전 저장소의 데이터와 맞지 않아 옮길 수 없습니다(열쇠 파일이 지워졌거나 바뀌었습니다).';

/** 지금 열쇠로 예전 저장소의 암호문이 풀리는지(성도 목록과 맨 앞 헌금 한 건). 평문이면 확인할 것이 없어 true */
async function legacyKeyOpens(): Promise<boolean> {
  try {
    await openKv(KEYS.members, await db.kv.get(KEYS.members));
    const row = await db.donations.toCollection().first();
    if (row?.enc) await openDonations([row]);
    return true;
  } catch {
    return false;
  }
}

/** 옮기지 않는 예전 표시(건별 암호화 완료·예전 시연 복구 정보) */
const SKIP_KV = new Set<string>([KEYS.encrypted, KEYS.demoRestore]);

/**
 * 아직 옮기지 않았으면 옮깁니다. 예전 저장소가 없으면 완료 표시만 남깁니다.
 * dataKey: 예전 저장소의 건별 암호를 풀 열쇠(base64, main이 줌). 다 쓰면 버립니다.
 */
export async function migrateFromIndexedDb(
  call: LedgerBackend,
  getDataKey: () => Promise<string>,
  onProgress?: (done: number, total: number) => void,
): Promise<void> {
  if (await call('migrated')) return;
  if (!(await legacyStorageExists())) return void (await call('migrateFinish')); // 새 PC: 옮길 것이 없음(새 저장소는 건드리지 않음)
  await setDataKey(keyFromBase64(await getDataKey()));
  try {
    await db.open();
    if (!(await legacyKeyOpens())) throw Object.assign(new Error(LEGACY_KEY_MISMATCH), { code: 'LEGACY_KEY_MISMATCH' });
    const months = await legacyMonths();
    const years = (await db.audits.orderBy('year').uniqueKeys()) as string[];
    const total = months.length + years.length + 2;
    let done = 0;
    const step = () => onProgress?.(++done, total);
    onProgress?.(0, total);

    await call('migrateBegin');
    const kvKeys = ((await db.kv.toCollection().primaryKeys()) as string[]).filter((k) => !SKIP_KV.has(k)).sort();
    const kvWrites = await Promise.all(kvKeys.map(async (key) => ({ key, value: await openKv(key, await db.kv.get(key)) })));
    await call('migrateWrite', kvWrites);
    step();

    const expectMonths: Record<string, [number, number]> = {};
    for (const ym of months) {
      const rows = await openDonations(await monthRows(ym));
      expectMonths[ym] = [rows.length, rows.reduce((s, r) => s + r.amount, 0)];
      await call('migrateWrite', [{ key: donationKey(ym), value: rows }]);
      step();
    }
    const expectAudits: Record<string, number> = {};
    for (const y of years) {
      const logs = await openAudits(await db.audits.where('year').equals(y).sortBy('seq'));
      expectAudits[y] = logs.length;
      await call('migrateWrite', [{ key: auditKey(y), value: logs }]);
      step();
    }

    const got = await call('migrateSummary');
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    const sortObj = <T>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
    const kvExpected = kvWrites.filter((w) => w.value !== null && w.value !== undefined).map((w) => w.key);
    if (!same(sortObj(got.months), sortObj(expectMonths)) || !same(sortObj(got.audits), sortObj(expectAudits)) || !same(got.kvKeys, kvExpected)) {
      throw new Error('옮긴 데이터의 건수·금액이 원래 데이터와 맞지 않아 옮기기를 멈췄습니다. 원래 데이터는 그대로 있습니다. 앱을 다시 실행해 보시고, 계속되면 이 메시지를 알려 주세요.');
    }
    await call('migrateFinish');
    step();
  } finally {
    db.close();
    await setDataKey(null);
  }
}
