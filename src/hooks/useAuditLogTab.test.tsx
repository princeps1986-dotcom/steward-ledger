// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AppProviders } from '../contexts/AppProviders';
import type { AuditLog, Donation, OfferingType } from '../contexts/types';
import { KEYS } from '../services/storage/keys';
import { auditAppend, transact } from '../services/storage/storageService';
import { REPORT_DELAY_MS, useReportFilters } from './useReportFilters';
import { useAuditLogTab } from './useAuditLogTab';

describe('useAuditLogTab', () => {
  it('헌금을 모두 지워 헌금 연도 목록에 없는 해의 삭제 이력도 보여 준다', async () => {
    const before = { id: 'd1', date: '2024-03-03', memberId: null, donorDisplayName: '무명1', offeringTypeId: 't', amount: 1000, createdAt: 'c' } as Donation;
    const log: AuditLog = { id: 'l1', targetId: 'd1', action: 'DELETE', beforeSnapshot: before, afterSnapshot: null, reason: '잘못 입력한 내역', timestamp: '2024-03-03T01:00:00.000Z' };
    await transact(async () => ({ writes: [auditAppend('2024', [log])], result: 0 })); // 2024년에는 헌금이 하나도 없음
    const { result, unmount } = renderHook(() => {
      const f = useReportFilters();
      return { f, logs: useAuditLogTab(f) };
    }, { wrapper: AppProviders });
    await waitFor(() => expect(result.current.f.yearOptions).toContain('2024')); // 연도 목록에서도 고를 수 있음
    act(() => {
      result.current.f.setPeriodType('YEAR');
      result.current.f.setYear('2024');
    });
    await act(() => new Promise<void>((r) => setTimeout(r, REPORT_DELAY_MS + 50)));
    await waitFor(() => expect(result.current.logs.map((l) => l.id)).toEqual(['l1']));
    expect(result.current.logs[0].actionLabel).toBe('삭제');
    // 남은 예약 작업이 jsdom 환경이 닫힌 뒤 실행되어 "window is not defined"가 나지 않도록 기다린 뒤 해제
    await act(() => new Promise<void>((r) => setTimeout(r, REPORT_DELAY_MS + 50)));
    unmount();
  });

  it('기간 삭제 요약은 범위·건수·금액과 종류별 합계(종류 순서대로, 지워진 종류는 맨 뒤)를 한 줄 글로 보여 준다', async () => {
    const type = (id: string, name: string, sortOrder: number): OfferingType => ({ id, name, displayArea: 'PRIMARY', quickAmounts: [], sortOrder, isActive: true });
    const log: AuditLog = {
      id: 'p1',
      action: 'PERIOD_DELETE',
      from: '2023-01',
      to: '2023-02',
      count: 4,
      amount: 41000,
      byType: [
        { offeringTypeId: 'gone1', count: 1, amount: 1000 },
        { offeringTypeId: 'thanks', count: 1, amount: 10000 },
        { offeringTypeId: 'gone2', count: 1, amount: 20000 },
        { offeringTypeId: 'tithe', count: 1, amount: 10000 },
      ],
      reason: '잘못 가져온 자료 정리',
      timestamp: '2023-03-01T01:00:00.000Z',
    };
    await transact(async () => ({ writes: [{ key: KEYS.offeringTypes, value: [type('thanks', '감사헌금', 2), type('tithe', '십일조', 1)] }, auditAppend('2023', [log])], result: 0 }));
    const { result, unmount } = renderHook(() => {
      const f = useReportFilters();
      return { f, logs: useAuditLogTab(f) };
    }, { wrapper: AppProviders });
    await waitFor(() => expect(result.current.f.yearOptions).toContain('2023'));
    act(() => {
      result.current.f.setPeriodType('YEAR');
      result.current.f.setYear('2023');
    });
    await act(() => new Promise<void>((r) => setTimeout(r, REPORT_DELAY_MS + 50)));
    await waitFor(() => expect(result.current.logs.map((l) => l.id)).toEqual(['p1']));
    expect(result.current.logs[0]).toMatchObject({
      actionLabel: '기간 삭제',
      before: null,
      after: null,
      summary: '2023-01 ~ 2023-02 · 4건 · 41,000원 (십일조 1건 10,000원, 감사헌금 1건 10,000원, (삭제된 종류) 1건 1,000원, (삭제된 종류) 1건 20,000원)',
    });
    await act(() => new Promise<void>((r) => setTimeout(r, REPORT_DELAY_MS + 50)));
    unmount();
  });
});
