// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, configure, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// 지문(SHA-256)은 비동기라 전체 시험을 동시에 돌리면 기본 1초를 넘길 때가 있어(1,157ms에 실패한 적 있음) 넉넉히 기다립니다.
configure({ asyncUtilTimeout: 5000 });
import type { Donation } from '../contexts/types';
import { AppProviders } from '../contexts/AppProviders';
import { useOfferingTypes } from '../contexts/OfferingTypeContext';
import { useSettingsSelector } from '../contexts/SettingsContext';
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
    const cloudUpload = vi.fn(async (_key: string, _body: string) => ({ ok: true as const }));
    window.desktop = { cloudUpload } as unknown as DesktopApi;
    setCurrentUser({ email: 'a@b.c', role: 'finance' });
    const first = filters(gift(10000));
    const { result, rerender } = renderHook(({ f }) => ({ ...useCloudUpload(f), settingsLoaded: useSettingsSelector((s) => s.loaded), types: useOfferingTypes() }), { wrapper: AppProviders, initialProps: { f: first } });
    // 헌금 종류·설정을 다 읽기 전에 올리면 뒤늦게 읽은 값으로 표와 표시가 바뀝니다(느린 PC에서 시험이 실패하던 원인).
    await waitFor(() => expect(result.current.settingsLoaded && result.current.types.length > 0).toBe(true));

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

    // 올린 기간의 헌금을 모두 지우면 0건 보고서로 덮어쓸 수 있음(웹에 지운 헌금이 남지 않게)
    rerender({ f: filters([]) });
    await waitFor(() => expect(result.current.mark).toBe('changed'));
    expect(result.current.disabled).toBe(false);
    await act(() => result.current.upload());
    const sent = JSON.parse(cloudUpload.mock.calls.at(-1)![1] as string);
    expect([sent.count, sent.total, sent.rows]).toEqual([0, 0, []]);
    await waitFor(() => expect(result.current.mark).toBe('uploaded'));

    // 한 번도 올리지 않은 빈 기간은 올릴 것이 없음
    const empty = renderHook(() => useCloudUpload({ ...filters([]), personRange: { start: '2026-11-29', end: '2026-12-05' } } as ReportFilters), { wrapper: AppProviders });
    expect(empty.result.current.disabled).toBe(true);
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
