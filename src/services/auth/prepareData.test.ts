import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesktopApi } from '../desktopBridge';
import { db } from '../storage/db';
import { KEYS } from '../storage/keys';
import { legacyStorageExists } from '../storage/migrateFromIndexedDb';
import { getItem } from '../storage/storageService';
import { resetStorage, testStore } from '../storage/testLedger';
import { KEY_MISMATCH, prepareData, startOver } from './prepareData';

const KEY_B64 = Buffer.alloc(32, 7).toString('base64');
const members = [{ id: 'm1', name: '홍길동', position: '집사', isFamilyHead: true, isActive: true, createdAt: 'x', updatedAt: 'x' }];

type Open = Awaited<ReturnType<DesktopApi['ledgerOpen']>>;
function fakeApi(o: { open?: Open; startOver?: Awaited<ReturnType<DesktopApi['ledgerStartOver']>>; backupFails?: boolean } = {}) {
  const lines: string[] = [];
  const api = {
    ledgerOpen: vi.fn(async (): Promise<Open> => o.open ?? { ok: true }),
    ledgerStartOver: vi.fn(async () => o.startOver ?? { ok: true as const }),
    dataKey: vi.fn(async () => ({ key: KEY_B64 })),
    backupBegin: vi.fn(async () => (o.backupFails ? null : 7)),
    backupWrite: vi.fn(async (_id: number, line: string) => (lines.push(line), true)),
    backupEnd: vi.fn(async () => 'C:/backup/backup_x.slbk'),
    backupAbort: vi.fn(async () => true),
  };
  return { api: api as unknown as DesktopApi, mock: api, lines };
}

/** 예전 저장소에 평문 성도 목록 하나(암호화 전 앱이 남긴 모양) */
async function seedLegacyMembers(): Promise<void> {
  await db.open();
  await db.kv.put(members, KEYS.members);
  db.close();
}

beforeEach(async () => {
  resetStorage();
  db.close();
  await Dexie.delete('church-offering-ledger');
});

describe('prepareData', () => {
  it('새 PC: 저장소를 열고, 옮길 것이 없으면 백업 없이 바로 쓴다', async () => {
    const { api, mock } = fakeApi();
    expect(await prepareData(api)).toEqual({ ok: true });
    expect(mock.ledgerOpen).toHaveBeenCalledTimes(1);
    expect(testStore.migrated()).toBe(true);
    expect(mock.backupBegin).not.toHaveBeenCalled();
    expect(mock.dataKey).not.toHaveBeenCalled();
  });

  it('예전 저장소의 데이터를 옮긴 뒤 자동 백업을 만들고 예전 저장소를 지운다', async () => {
    await seedLegacyMembers();
    const { api, mock, lines } = fakeApi();
    expect(await prepareData(api)).toEqual({ ok: true });
    expect(await getItem(KEYS.members)).toEqual(members);
    expect(mock.backupBegin).toHaveBeenCalledWith({ kind: 'close' });
    expect(lines.some((l) => l.includes('홍길동'))).toBe(true);
    expect(mock.backupEnd).toHaveBeenCalledTimes(1);
    expect(await legacyStorageExists()).toBe(false);
  });

  it('옮긴 뒤 백업을 못 만들면 예전 저장소를 남겨 두고 앱은 연다. 다음 로그인 때 백업하고 지운다', async () => {
    await seedLegacyMembers();
    expect(await prepareData(fakeApi({ backupFails: true }).api)).toEqual({ ok: true });
    expect(await legacyStorageExists()).toBe(true);
    const { api, mock } = fakeApi();
    expect(await prepareData(api)).toEqual({ ok: true });
    expect(mock.dataKey).not.toHaveBeenCalled(); // 다시 옮기지 않음
    expect(mock.backupEnd).toHaveBeenCalledTimes(1);
    expect(await legacyStorageExists()).toBe(false);
  });

  it('열쇠가 저장소 파일과 맞지 않으면 열쇠를 잃은 것으로 알린다', async () => {
    const { api, mock } = fakeApi({ open: { error: 'x', code: 'KEY_MISMATCH', hasData: true } });
    expect(await prepareData(api)).toEqual({ ok: false, keyLost: true, error: KEY_MISMATCH });
    expect(mock.ledgerStartOver).not.toHaveBeenCalled();
  });

  it('열쇠를 풀 수 없고 저장소에 데이터가 있으면 새로 시작하지 않고 알린다', async () => {
    const { api, mock } = fakeApi({ open: { error: '풀 수 없음', code: 'DATA_KEY_UNREADABLE', hasData: true } });
    expect(await prepareData(api)).toEqual({ ok: false, keyLost: true, error: '풀 수 없음' });
    expect(mock.ledgerStartOver).not.toHaveBeenCalled();
  });

  it('열쇠를 풀 수 없어도 저장소 파일이 없고 예전 저장소에도 데이터가 없으면 자동으로 새로 시작한다', async () => {
    const { api, mock } = fakeApi({ open: { error: '풀 수 없음', code: 'DATA_KEY_UNREADABLE', hasData: false } });
    expect(await prepareData(api)).toEqual({ ok: true });
    expect(mock.ledgerStartOver).toHaveBeenCalledTimes(1);
  });

  it('열쇠를 풀 수 없는데 예전 저장소에 데이터가 있으면 알린다', async () => {
    await seedLegacyMembers();
    const { api, mock } = fakeApi({ open: { error: '풀 수 없음', code: 'DATA_KEY_UNREADABLE', hasData: false } });
    expect(await prepareData(api)).toMatchObject({ ok: false, keyLost: true });
    expect(mock.ledgerStartOver).not.toHaveBeenCalled();
  });

  it('그 밖의 열기 오류는 그대로 알린다', async () => {
    expect(await prepareData(fakeApi({ open: { error: '디스크 오류', code: 'SQLITE_IOERR' } }).api)).toEqual({ ok: false, keyLost: false, error: '디스크 오류' });
  });
});

describe('startOver', () => {
  it('관리자가 아니면 아무것도 하지 않는다', async () => {
    const { api, mock } = fakeApi();
    expect(await startOver(api, 'finance')).toMatchObject({ ok: false, keyLost: true });
    expect(mock.ledgerStartOver).not.toHaveBeenCalled();
  });

  it('main이 저장소를 새로 연 뒤 예전 저장소를 지우고 다시 준비한다', async () => {
    await seedLegacyMembers();
    const { api, mock } = fakeApi();
    expect(await startOver(api, 'admin')).toEqual({ ok: true });
    expect(mock.ledgerStartOver).toHaveBeenCalledTimes(1);
    expect(await legacyStorageExists()).toBe(false);
    expect(await getItem(KEYS.members)).toBeNull();
  });

  it('저장소는 멀쩡하고(main이 거절) 예전 저장소도 없으면 거절 사유를 알린다', async () => {
    const { api } = fakeApi({ startOver: { error: '데이터 열쇠가 정상이라 지우지 않습니다.' } as never });
    expect(await startOver(api, 'admin')).toEqual({ ok: false, keyLost: true, error: '데이터 열쇠가 정상이라 지우지 않습니다.' });
  });
});
