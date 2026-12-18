import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuditLog, Donation } from '../../contexts/types';
import { encryptJson, setDataKey } from './cipher';
import { db } from './db';
import { KEYS } from './keys';
import { LEGACY_KEY_MISMATCH, legacyHasRows, legacyStorageExists, migrateFromIndexedDb } from './migrateFromIndexedDb';
import { callLedger, getItem, listAuditKeys, readMonth } from './storageService';
import { kvGet, rawDonations, resetStorage, testStore } from './testLedger';

const KEY = Buffer.alloc(32, 7);
const KEY_B64 = KEY.toString('base64');
const don = (id: string, date: string, amount: number, extra: Partial<Donation> = {}): Donation => ({
  id, date, memberId: 'm1', donorDisplayName: '홍길동', familyGroupIdSnapshot: null, offeringTypeId: 't1', amount, createdAt: `2025-01-01T00:00:0${id.length}.000Z`, ...extra,
});
const log = (id: string, d: Donation): AuditLog => ({ id, targetId: d.id, action: 'DELETE', beforeSnapshot: d, afterSnapshot: null, reason: '시험 사유', timestamp: `2025-02-0${id}T00:00:00Z` });
const members = [{ id: 'm1', name: '홍길동', position: '집사', isFamilyHead: true, isActive: true, createdAt: 'x', updatedAt: 'x' }];

/** 예전 앱이 남긴 모양 그대로(건별 암호화) 예전 저장소에 넣습니다. */
async function seedLegacy(o: { plainRow?: Donation } = {}): Promise<void> {
  await setDataKey(KEY);
  await db.open();
  const seal = async ({ amount, donorDisplayName, memo, ...open }: Donation) => ({ ...open, enc: await encryptJson({ amount, donorDisplayName, memo }, `d:${open.id}`) }) as never;
  await db.donations.bulkPut([await seal(don('a', '2025-03-02', 5000, { memo: '메모' })), await seal(don('b', '2025-03-09', 7000)), await seal(don('c', '2026-01-04', 10000))]);
  if (o.plainRow) await db.donations.put(o.plainRow);
  const { id, targetId, action, timestamp, ...secret } = log('1', don('x', '2025-03-01', 1)) as AuditLog & { targetId: string };
  await db.audits.add({ id, targetId, action, timestamp, year: '2025', enc: await encryptJson(secret, `a:${id}`) } as never);
  await db.kv.put({ enc: await encryptJson(members, 'members') }, KEYS.members);
  await db.kv.put({ theme: 'DARK', lockedYears: ['2025'] }, KEYS.settings);
  await db.kv.put(true, KEYS.dirty);
  await db.kv.put(true, KEYS.encrypted);
  db.close();
  await setDataKey(null);
}

beforeEach(async () => {
  resetStorage();
  db.close();
  await Dexie.delete('church-offering-ledger');
});
afterEach(() => vi.restoreAllMocks());

describe('예전 저장소(IndexedDB) → SQLite 옮기기', () => {
  it('암호를 풀어 헌금·이력·성도·설정을 그대로 옮기고 완료 표시를 남긴다(예전 표시는 옮기지 않음)', async () => {
    await seedLegacy({ plainRow: don('p', '2025-03-15', 300) }); // 암호화 전 평문 행도 섞여 있음
    const progress: number[] = [];
    await migrateFromIndexedDb(callLedger, async () => KEY_B64, (done) => progress.push(done));

    expect(testStore.migrated()).toBe(true);
    expect((await readMonth('2025-03')).map((d) => [d.id, d.amount, d.donorDisplayName, d.memo])).toEqual([
      ['a', 5000, '홍길동', '메모'],
      ['b', 7000, '홍길동', undefined],
      ['p', 300, '홍길동', undefined],
    ]);
    expect(await readMonth('2026-01')).toHaveLength(1);
    expect(await listAuditKeys()).toEqual(['audit_logs_2025']);
    expect(await getItem('audit_logs_2025')).toEqual([log('1', don('x', '2025-03-01', 1))]);
    expect(await getItem(KEYS.members)).toEqual(members);
    expect(kvGet(KEYS.settings)).toEqual({ theme: 'DARK', lockedYears: ['2025'] });
    expect(kvGet(KEYS.dirty)).toBe(true);
    expect(kvGet(KEYS.encrypted)).toBeUndefined();
    expect(progress.at(-1)).toBe(progress.length - 1);
    expect(await legacyStorageExists()).toBe(true); // 원본은 백업 뒤에 따로 지움(prepareData)
  });

  it('이미 옮겼으면 다시 옮기지 않는다', async () => {
    await seedLegacy();
    await migrateFromIndexedDb(callLedger, async () => KEY_B64);
    const begin = vi.spyOn(testStore, 'migrateBegin');
    const key = vi.fn(async () => KEY_B64);
    await migrateFromIndexedDb(callLedger, key);
    expect(begin).not.toHaveBeenCalled();
    expect(key).not.toHaveBeenCalled();
  });

  it('예전 저장소가 없으면(새 PC) 새 저장소는 건드리지 않고 완료 표시만 남긴다', async () => {
    const key = vi.fn(async () => KEY_B64);
    await callLedger('commit', [{ key: KEYS.settings, value: { theme: 'LIGHT' } }], {}, 'admin');
    await migrateFromIndexedDb(callLedger, key);
    expect(testStore.migrated()).toBe(true);
    expect(key).not.toHaveBeenCalled();
    expect(kvGet(KEYS.settings)).toEqual({ theme: 'LIGHT' });
    expect(await legacyStorageExists()).toBe(false);
  });

  it('도중에 실패하면 완료 표시가 없고, 다음에 처음부터 다시 옮겨 같은 결과가 된다(반쯤 옮긴 행이 두 번 담기지 않음)', async () => {
    await seedLegacy();
    const write = testStore.migrateWrite;
    let n = 0;
    vi.spyOn(testStore, 'migrateWrite').mockImplementation((w) => {
      if (++n === 3) throw new Error('도중에 꺼짐');
      return write(w);
    });
    await expect(migrateFromIndexedDb(callLedger, async () => KEY_B64)).rejects.toThrow('도중에 꺼짐');
    expect(testStore.migrated()).toBe(false);
    vi.restoreAllMocks();
    await migrateFromIndexedDb(callLedger, async () => KEY_B64);
    expect(testStore.migrated()).toBe(true);
    expect(rawDonations().map((d) => d.id)).toEqual(['a', 'b', 'c']);
  });

  it('옮긴 건수·금액이 원본과 다르면 완료 표시를 남기지 않는다', async () => {
    await seedLegacy();
    const summary = testStore.migrateSummary;
    vi.spyOn(testStore, 'migrateSummary').mockImplementation(() => {
      const s = summary();
      s.months['2025-03'] = [2, 1];
      return s;
    });
    await expect(migrateFromIndexedDb(callLedger, async () => KEY_B64)).rejects.toThrow('맞지 않아');
    expect(testStore.migrated()).toBe(false);
  });

  it('열쇠가 예전 데이터와 맞지 않으면 아무것도 옮기지 않고 알린다', async () => {
    await seedLegacy();
    const err = await migrateFromIndexedDb(callLedger, async () => Buffer.alloc(32, 9).toString('base64')).catch((e: unknown) => e);
    expect(err).toMatchObject({ message: LEGACY_KEY_MISMATCH, code: 'LEGACY_KEY_MISMATCH' });
    expect(testStore.migrated()).toBe(false);
    expect(rawDonations()).toEqual([]);
  });

  it('열쇠 없이 예전 저장소에 데이터가 있는지 안다', async () => {
    expect(await legacyHasRows()).toBe(false);
    await seedLegacy();
    expect(await legacyHasRows()).toBe(true);
  });
});
