// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../contexts/AppProviders';
import { useAllAudits } from '../contexts/DonationContext';
import type { AuditLog, Donation } from '../contexts/types';
import { setCurrentUser } from '../services/auth/currentUser';
import { kvPut, testStore } from '../services/storage/testLedger';
import { auditAppend, KEYS, monthWrite, transact } from '../services/storage/storageService';
import { useBackupReminder } from './useAppShell';
import { useAuditLogTab } from './useAuditLogTab';
import { useReloadAllData } from './useReloadAllData';
import { useReportFilters } from './useReportFilters';

// 읽기 실패가 '없음'·'0건'으로 보이지 않고 반드시 화면에 알려지는지
const reported: string[] = [];
const fail = () => {
  throw new Error('읽기 실패');
};
const failKeys = (bad: (k: string) => boolean) => {
  const get = testStore.getItems;
  return vi.spyOn(testStore, 'getItems').mockImplementation((keys) => (keys.some(bad) ? fail() : get(keys)));
};
const failKey = (key: string) => void failKeys((k) => k === key);

beforeEach(async () => {
  reported.length = 0;
  vi.stubGlobal('reportError', (e: Error) => reported.push(e.message));
  setCurrentUser({ email: 'a@b.c', role: 'admin' });
  const d = { id: 'a', date: '2024-01-07', memberId: null, donorDisplayName: 'x', offeringTypeId: 't', amount: 1, createdAt: 'c', updatedAt: 'x' } as Donation;
  const log = { id: 'l', targetId: 'a', action: 'DELETE', beforeSnapshot: d, afterSnapshot: null, reason: 'r', timestamp: '2024-02-01T00:00:00.000Z' } as AuditLog;
  await transact(async () => ({ writes: [monthWrite('2024-01', [d]), { key: 'audit_logs_2024', value: [] }], result: 0 }), { ignoreYearLocks: true });
  await transact(async () => ({ writes: [auditAppend('2024', [log])], result: 0 }));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('읽기 실패 알림', () => {
  it.each([
    ['헌금이 있는 연도 목록', () => void vi.spyOn(testStore, 'listDonationMonths').mockImplementation(fail)],
    ['이력이 있는 연도 목록', () => void vi.spyOn(testStore, 'listAuditYears').mockImplementation(fail)],
    ['성도 명단', () => failKey(KEYS.members)],
    ['헌금 종류', () => failKey(KEYS.offeringTypes)],
    ['설정', () => failKey(KEYS.settings)],
  ])('%s을 읽지 못하면 알린다', async (what, breakIt) => {
    breakIt();
    const h = renderHook(() => useReportFilters(false), { wrapper: AppProviders });
    await waitFor(() => expect(reported.some((m) => m.startsWith(what))).toBe(true));
    h.unmount();
  });

  it('이력 탭은 읽지 못하면 실패로 표시하고, 다시 열면 다시 읽는다', async () => {
    const open = () => renderHook(() => ({ ...useAuditLogTab(useReportFilters(false)), audits: useAllAudits() }), { wrapper: AppProviders });
    const spy = failKeys((k) => k.startsWith('audit_logs_'));
    const h = open();
    await waitFor(() => expect(h.result.current.failed).toBe(true));
    await act(() => new Promise((r) => setTimeout(r, 100))); // 연도 목록이 바뀌어 다시 확인해도 실패 표시가 남음
    expect(h.result.current.failed).toBe(true);
    h.unmount();
    spy.mockRestore();
    const again = open();
    await waitFor(() => expect(again.result.current.audits['2024']).toHaveLength(1));
    expect(again.result.current.failed).toBe(false);
    again.unmount();
  });

  it('바뀐 연도를 확인하지 못하면 바뀐 것으로 보고 백업을 권한다', async () => {
    vi.stubGlobal('desktop', {});
    const now = new Date().toISOString();
    await transact(async () => ({ writes: [monthWrite('2026-01', [{ id: 'b', date: '2026-01-04', memberId: null, donorDisplayName: 'x', offeringTypeId: 't', amount: 1, createdAt: 'c' }]), { key: KEYS.settings, value: { manualBackupAt: { 2024: now, 2026: now } } }], result: 0 }));
    kvPut(KEYS.manualDirtyYears, []);
    const open = () => renderHook(() => useBackupReminder([], () => undefined), { wrapper: AppProviders });
    const ok = open();
    await act(() => new Promise((r) => setTimeout(r, 150)));
    expect(ok.result.current.text).toBeNull();
    ok.unmount();
    failKey(KEYS.manualDirtyYears);
    const h = open();
    await waitFor(() => expect(h.result.current.text).toContain('2024'));
    h.unmount();
  });

  it('복원·초기화 뒤 다시 읽기에 실패해도 작업 실패로 던지지 않고 따로 알린다', async () => {
    const h = renderHook(() => useReloadAllData(), { wrapper: AppProviders });
    await act(() => new Promise((r) => setTimeout(r, 100)));
    vi.spyOn(testStore, 'listDonationMonths').mockImplementation(fail);
    vi.spyOn(testStore, 'readMonth').mockImplementation(fail);
    await act(() => h.result.current());
    expect(reported.some((m) => m.startsWith('바뀐 내용'))).toBe(true);
    h.unmount();
  });
});
