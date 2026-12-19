// 시험용 저장소: 시험 파일마다 메모리 SQLite를 띄워 storageService의 길로 씁니다(src/testSetup.ts가 불러옴).
// 시험은 testStore 함수를 vi.spyOn으로 바꿔 저장소 실패를 흉내 내고, kvPut·rawDonations로 저장 상태를 직접 넣고 봅니다.
import Database from 'better-sqlite3-multiple-ciphers';
import type { Donation } from '../../contexts/types';
import { betterSqliteDb, createLedgerStore } from './ledgerStore';
import { localBackend, setLedgerBackend } from './storageService';

const conn = new Database(':memory:');
export const testStore = createLedgerStore(betterSqliteDb(conn));
setLedgerBackend(localBackend(testStore));

/** 저장소를 비웁니다(시험 사이 초기화) */
export const resetStorage = (): void => void conn.exec('DELETE FROM kv; DELETE FROM donations; DELETE FROM audits; DELETE FROM meta;');

/** kv 값을 그대로 넣거나(null이면 지움) 읽습니다(쓰기 길목의 역할·잠금·변경 표시 없이). */
export function kvPut(key: string, value: unknown): void {
  if (value === null) conn.prepare('DELETE FROM kv WHERE key = ?').run(key);
  else conn.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
}
export const kvGet = (key: string): unknown => {
  const row = conn.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? JSON.parse(row.value) : undefined;
};

/** 저장된 헌금 행 전체(기본키 순) */
export const rawDonations = (): Donation[] => conn.prepare('SELECT * FROM donations ORDER BY date, id').all() as Donation[];
export const donationCount = (): number => (conn.prepare('SELECT COUNT(*) n FROM donations').get() as { n: number }).n;

/** 헌금 행을 그대로 넣습니다(쓰기 길목 없이) */
export function putDonations(rows: readonly Donation[]): void {
  const st = conn.prepare('INSERT OR REPLACE INTO donations (date, id, memberId, donorDisplayName, familyGroupIdSnapshot, offeringTypeId, amount, memo, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  conn.transaction(() => {
    for (const d of rows) st.run(d.date, d.id, d.memberId ?? null, d.donorDisplayName, d.familyGroupIdSnapshot ?? null, d.offeringTypeId, d.amount, d.memo ?? null, d.createdAt);
  })();
}

/** 그 해 이력 행의 기록 순서 번호(seq) */
export const auditSeqs = (year: string): number[] => (conn.prepare('SELECT seq FROM audits WHERE year = ? ORDER BY seq').all(year) as { seq: number }[]).map((r) => r.seq);

/** 저장소 전체를 잠시 쓸 수 없게 합니다(모든 호출이 실패). 되돌리려면 restoreStorage() */
export const breakStorage = (): void =>
  setLedgerBackend(async () => {
    throw new Error('저장소 읽기 실패(시험)');
  });
export const restoreStorage = (): void => setLedgerBackend(localBackend(testStore));
