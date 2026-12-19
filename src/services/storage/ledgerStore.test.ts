import { beforeEach, describe, expect, it } from 'vitest';
import type { Donation } from '../../contexts/types';
import { NOT_ALLOWED } from '../auth/roles';
import { KEYS } from './keys';
import { CLEAR_DONATIONS_KEY } from './ledgerStore';
import { kvPut, rawDonations, resetStorage, testStore } from './testLedger';

const don = (id: string, date: string): Donation => ({ id, date, memberId: null, donorDisplayName: '무명', familyGroupIdSnapshot: null, offeringTypeId: 't1', amount: 1000, createdAt: 'c' });

beforeEach(() => resetStorage());

// 화면을 거치지 않고 저장 단계(main)를 바로 불러도 막혀야 하는 쓰기들
describe('저장 단계의 권한 확인', () => {
  it('키의 달과 다른 날짜의 행은 거절한다(잠긴 연도를 다른 달 키로 우회하지 못함)', () => {
    kvPut(KEYS.settings, { lockedYears: ['2024'] });
    const sneak = { key: 'donations_2026-01', value: null, rowOps: { puts: [don('x', '2024-05-05')], deletes: [] } };
    expect(() => testStore.commit([sneak], {}, 'admin')).toThrow('맞지 않습니다');
    expect(() => testStore.commit([{ key: 'donations_2026-01', value: [don('y', '2024-05-05')] }], {}, 'admin')).toThrow('맞지 않습니다');
    expect(rawDonations()).toEqual([]);
  });

  it('헌금 전체 지우기와 한 해 이력 통째 교체는 복원·초기화(관리자) 때만 된다', () => {
    testStore.commit([{ key: 'donations_2026-01', value: null, rowOps: { puts: [don('a', '2026-01-04')], deletes: [] } }], {}, 'finance');
    expect(() => testStore.commit([{ key: CLEAR_DONATIONS_KEY, value: null }], {}, 'finance')).toThrow(NOT_ALLOWED);
    expect(() => testStore.commit([{ key: 'audit_logs_2026', value: [] }], {}, 'finance')).toThrow(NOT_ALLOWED);
    expect(() => testStore.commit([{ key: CLEAR_DONATIONS_KEY, value: null }], { ignoreYearLocks: true }, 'finance')).toThrow(NOT_ALLOWED);
    expect(rawDonations()).toHaveLength(1);
    testStore.commit([{ key: CLEAR_DONATIONS_KEY, value: null }], { ignoreYearLocks: true }, 'admin');
    expect(rawDonations()).toEqual([]);
  });

  it('연도 잠금 풀기는 관리자만, 잠그기는 입력 권한이 있어야 한다', () => {
    kvPut(KEYS.settings, { theme: 'LIGHT', lockedYears: ['2024'] });
    expect(() => testStore.commit([{ key: KEYS.settings, value: { theme: 'LIGHT', lockedYears: [] } }], {}, 'finance')).toThrow(NOT_ALLOWED);
    expect(() => testStore.commit([{ key: KEYS.settings, value: { theme: 'DARK', lockedYears: ['2024', '2025'] } }], {}, 'viewer')).toThrow(NOT_ALLOWED);
    testStore.commit([{ key: KEYS.settings, value: { theme: 'DARK', lockedYears: ['2024'] } }], {}, 'viewer'); // 화면 테마는 열람자도
    testStore.commit([{ key: KEYS.settings, value: { theme: 'DARK', lockedYears: ['2024', '2025'] } }], {}, 'finance');
    testStore.commit([{ key: KEYS.settings, value: { theme: 'DARK', lockedYears: [] } }], {}, 'admin');
  });

  it('열람자는 화면 표시용 설정만 바꿀 수 있고, 자동 백업 끄기 같은 설정과 다른 표시는 못 쓴다', () => {
    testStore.commit([{ key: KEYS.settings, value: { theme: 'DARK', seenVersion: '9.9.9' } }], {}, 'viewer'); // 저장된 설정이 없어도(기본값과 비교)
    expect(() => testStore.commit([{ key: KEYS.settings, value: { theme: 'DARK', seenVersion: '9.9.9', autoBackupEnabled: false } }], {}, 'viewer')).toThrow(NOT_ALLOWED);
    expect(() => testStore.commit([{ key: KEYS.restoreMarker, value: { at: 'x' } }], {}, 'viewer')).toThrow(NOT_ALLOWED);
    expect(() => testStore.commit([{ key: KEYS.dirty, value: false }], {}, 'viewer')).toThrow(NOT_ALLOWED);
    testStore.commit([{ key: KEYS.settings, value: { autoBackupEnabled: false } }], {}, 'finance');
  });

  it('표기명·입력 시각이 빠진 예전 행도 멈추지 않고 저장한다', () => {
    const { donorDisplayName: _n, createdAt: _c, ...old } = don('o', '2026-02-01');
    testStore.commit([{ key: 'donations_2026-02', value: [old as Donation] }], { ignoreYearLocks: true }, 'admin');
    expect(rawDonations().map((d) => [d.id, d.donorDisplayName, d.createdAt])).toEqual([['o', '', '']]);
  });

  it('다른 연도에 남은 같은 내역(strayRowKeys)을 id로 찾는다', () => {
    testStore.commit([{ key: 'donations_2025-03', value: null, rowOps: { puts: [don('a', '2025-03-02'), don('b', '2025-03-09')], deletes: [] } }, { key: 'donations_2026-01', value: null, rowOps: { puts: [don('a2', '2026-01-04')], deletes: [] } }], {}, 'admin');
    const ids = [...Array.from({ length: 700 }, (_, i) => `x${i}`), 'b', 'a2'];
    expect(testStore.strayRowKeys(ids, ['2026'])).toEqual([['2025-03-09', 'b']]);
  });

  it('옮기기를 마친 뒤에는 옮기기 쓰기로 데이터를 바꿀 수 없다', () => {
    testStore.migrateFinish();
    expect(() => testStore.migrateWrite([{ key: CLEAR_DONATIONS_KEY, value: null }])).toThrow('이미 옮긴');
    expect(() => testStore.migrateBegin()).toThrow('이미 옮긴');
  });
});
