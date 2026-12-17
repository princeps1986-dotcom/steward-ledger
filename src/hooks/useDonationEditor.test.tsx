// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppProviders } from '../contexts/AppProviders';
import type { Donation } from '../contexts/types';
import { setCurrentUser } from '../services/auth/currentUser';
import { resetAllData } from '../services/backup/backupService';
import type { DesktopApi } from '../services/desktopBridge';
import { monthWrite, readMonth, transact } from '../services/storage/storageService';
import { hasUnsavedChanges } from './unsavedChanges';
import { useDonationEditor } from './useDonationEditor';

// 1.5.0 전에 저장된 1원 단위 기록
const old: Donation = { id: 'd1', date: '2025-03-02', memberId: null, donorDisplayName: '무명#1', familyGroupIdSnapshot: null, offeringTypeId: 't1', amount: 10005, createdAt: '2025-03-02T00:00:00.000Z' };

beforeEach(async () => {
  window.desktop = new Proxy({}, { get: () => async () => null }) as DesktopApi;
  setCurrentUser({ email: 'me@b.c', role: 'admin' });
  await resetAllData();
  await transact(async () => ({ writes: [{ key: 'settings', value: null }, monthWrite('2025-03', [old])], result: 0 }), { ignoreYearLocks: true });
});
afterEach(() => {
  delete window.desktop;
  setCurrentUser(null);
});

describe('useDonationEditor 금액 단위', () => {
  it('예전 1원 단위 기록도 금액을 그대로 두면 메모를 고칠 수 있다', async () => {
    const { result } = renderHook(() => useDonationEditor(), { wrapper: AppProviders });
    act(() => result.current.open(old, 'EDIT'));
    act(() => result.current.setField('memo')('메모 추가'));
    act(() => result.current.setField('reason')('메모 정정'));
    await act(() => result.current.submit());
    expect(result.current.error).toBeNull();
    await waitFor(async () => expect((await readMonth('2025-03'))[0]).toMatchObject({ amount: 10005, memo: '메모 추가' }));
  });

  it('금액을 바꿀 때는 10원 단위만 받는다', async () => {
    const { result } = renderHook(() => useDonationEditor(), { wrapper: AppProviders });
    act(() => result.current.open(old, 'EDIT'));
    act(() => result.current.setField('amount')('10015'));
    act(() => result.current.setField('reason')('금액 정정'));
    await act(() => result.current.submit());
    expect(result.current.error).toContain('10원 단위');
  });

  it('금액 칸에 숫자가 아닌 글자는 들어가지 않는다', () => {
    const { result } = renderHook(() => useDonationEditor(), { wrapper: AppProviders });
    act(() => result.current.open(old, 'EDIT'));
    act(() => result.current.setField('amount')(''));
    for (const c of '3만5000') act(() => result.current.setField('amount')(result.current.draft!.amount + c));
    expect(result.current.draft!.amount).toBe('35,000');
    expect(result.current.error).toContain('숫자만');
  });

  it('고친 내용이 있을 때만 저장하지 않은 입력으로 알린다', () => {
    const { result } = renderHook(() => useDonationEditor(), { wrapper: AppProviders });
    act(() => result.current.open(old, 'EDIT'));
    expect(hasUnsavedChanges()).toBe(false);
    act(() => result.current.setField('memo')('메모'));
    expect(hasUnsavedChanges()).toBe(true);
    act(() => result.current.close());
    expect(hasUnsavedChanges()).toBe(false);
  });
});
