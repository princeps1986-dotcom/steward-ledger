// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Donation } from '../contexts/types';
import { AppProviders } from '../contexts/AppProviders';
import { setCurrentUser } from '../services/auth/currentUser';
import { KEYS, transact } from '../services/storage/storageService';
import type { DesktopApi } from '../services/desktopBridge';
import { useCloudUpload } from './useCloudUpload';
import type { ReportFilters } from './useReportFilters';

const week = { start: '2026-12-06', end: '2026-12-12' };
const gift = (amount: number): Donation[] => [
  { id: 'a', date: '2026-12-06', memberId: null, donorDisplayName: '무명1', offeringTypeId: 't1', amount, createdAt: 'c' } as Donation,
];
const filters = (donations: Donation[]) => ({ personKind: 'WEEK', personRange: week, donations, pending: false, loadFailed: false }) as unknown as ReportFilters;

afterEach(() => {
  delete window.desktop;
  setCurrentUser(null);
});

describe('useCloudUpload', () => {
  it('올리면 "올림", 그 기간 금액이 바뀌면 "올린 뒤 바뀜"', async () => {
    const cloudUpload = vi.fn(async () => ({ ok: true as const }));
    window.desktop = { cloudUpload } as unknown as DesktopApi;
    setCurrentUser({ email: 'a@b.c', role: 'finance' });
    const first = filters(gift(10000));
    const { result, rerender } = renderHook(({ f }) => useCloudUpload(f), { wrapper: AppProviders, initialProps: { f: first } });

    await waitFor(() => expect(result.current.disabled).toBe(false));
    expect(result.current.visible).toBe(true);
    expect(result.current.mark).toBe('none');

    await act(() => result.current.upload());
    expect(cloudUpload).toHaveBeenCalledWith('weekly/2026-12-06_2026-12-12.json', expect.stringContaining('"schema":1'));
    expect(result.current.message?.kind).toBe('info');
    await waitFor(() => expect(result.current.mark).toBe('uploaded'));
    expect(result.current.firstTime).toBe(false);

    rerender({ f: filters(gift(20000)) });
    await waitFor(() => expect(result.current.mark).toBe('changed'));
  });

  it('올리기가 실패하면 오류를 보이고 표시는 바꾸지 않음, 열람 역할에는 단추가 없음', async () => {
    window.desktop = { cloudUpload: async () => ({ error: '클라우드 인증에 실패했습니다.' }) } as unknown as DesktopApi;
    setCurrentUser({ email: 'a@b.c', role: 'admin' });
    const f = filters(gift(30000)); // 앞 시험에서 같은 주를 10,000원으로 올렸으므로 "올린 뒤 바뀜"
    const { result } = renderHook(() => useCloudUpload(f), { wrapper: AppProviders });
    await waitFor(() => expect(result.current.mark).toBe('changed'));
    await act(() => result.current.upload());
    expect(result.current.message).toEqual({ kind: 'error', text: '클라우드 인증에 실패했습니다.' });
    expect(result.current.mark).toBe('changed');

    setCurrentUser({ email: 'v@b.c', role: 'viewer' });
    const viewer = renderHook(() => useCloudUpload(f), { wrapper: AppProviders });
    expect(viewer.result.current.visible).toBe(false);
  });

  it('동명이인은 PC 화면처럼 연락처 뒷4자리를 이름에 붙여 올린다(사용자 결정, 웹도 PC와 같아야 함)', async () => {
    const cloudUpload = vi.fn(async (_key: string, _body: string) => ({ ok: true as const }));
    window.desktop = { cloudUpload } as unknown as DesktopApi;
    setCurrentUser({ email: 'a@b.c', role: 'admin' });
    const member = (id: string, phoneLast4: string) => ({
      id, name: '김철수', position: '', phoneLast4, isFamilyHead: true, familyGroupId: id, isActive: true, createdAt: 'c', updatedAt: 'c',
    });
    await transact(async () => ({ writes: [{ key: KEYS.members, value: [member('m1', '1234'), member('m2', '5678')] }], result: 0 }));
    const twins = [
      { id: 'x', date: '2026-12-07', memberId: 'm1', donorDisplayName: '김철수', offeringTypeId: 't1', amount: 1000, createdAt: 'c' },
      { id: 'y', date: '2026-12-07', memberId: 'm2', donorDisplayName: '김철수', offeringTypeId: 't1', amount: 2000, createdAt: 'c' },
    ] as Donation[];
    const f = filters(twins);
    const { result } = renderHook(() => useCloudUpload(f), { wrapper: AppProviders });
    await waitFor(() => expect(result.current.disabled).toBe(false));
    // 성도 목록이 불러와진 뒤의 표로 올리도록 기다림
    await waitFor(async () => {
      await act(() => result.current.upload());
      const body = JSON.parse(cloudUpload.mock.calls.at(-1)![1]) as { rows: { name: string }[] };
      expect(body.rows.map((r) => r.name).sort()).toEqual(['김철수(1234)', '김철수(5678)']);
    });
  });
});
