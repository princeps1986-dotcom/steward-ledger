import { beforeEach, expect, it } from 'vitest';
import type { Donation } from '../../contexts/types';
import { resetAllData } from '../backup/backupService';
import { interruptedRestore, payloadBackup, restoreFromFile, scanBackupFile } from '../backup/streamRestore';
import { resetStorage, rawDonations, donationCount, putDonations } from './testLedger';
import { getItem, KEYS } from './storageService';

// 예전 저장소(IndexedDB)에서는 저장소 요청 없는 await가 달마다 이어지면 트랜잭션을 놓쳐, 다 지우고도 실패했습니다(2026-12-15). 달이 많아도 끝까지 되는지 지킵니다.
const rows: Donation[] = Array.from({ length: 240 }, (_, i) => {
  const date = `${2007 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-01`;
  return { id: `d${i}`, date, memberId: null, donorDisplayName: '무명1', offeringTypeId: 't1', amount: 1000, createdAt: `${date}T00:00:00.000Z` };
});

beforeEach(async () => {
  resetStorage();
  putDonations(rows);
});

it('헌금이 240개월 치 있어도 전체 초기화가 오류 없이 끝난다', async () => {
  await expect(resetAllData()).resolves.toBeUndefined();
  expect(donationCount()).toBe(0);
  expect(await getItem(KEYS.members)).toEqual([]);
});

it('헌금이 240개월 치 있어도 전체 복원이 끝까지 된다', async () => {
  const kept = { ...rows[239], amount: 7000 };
  const file = payloadBackup({ appVersion: 't', exportedAt: '2026-12-15T00:00:00.000Z', payload: { members: [], offeringTypes: [], donationsByYear: { '2026': [kept] }, auditLogsByYear: {} } });
  const scan = await scanBackupFile(file, { hashChecked: true });
  if (!scan.ok) throw new Error(scan.error);
  await restoreFromFile(file, scan, ['2026'], undefined, true);
  expect(rawDonations().map((d) => [d.id, d.amount])).toEqual([['d239', 7000]]);
  expect(await interruptedRestore()).toBeNull();
});
