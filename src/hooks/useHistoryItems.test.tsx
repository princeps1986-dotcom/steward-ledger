// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AppProviders } from '../contexts/AppProviders';
import { useDonationActions } from '../contexts/DonationContext';
import type { Donation } from '../contexts/types';
import { monthWrite, transact } from '../services/storage/storageService';
import { useHistoryItems } from './useHistoryItems';

describe('useHistoryItems', () => {
  it('최근 입력의 무명 내역을 같은 번호가 있는 날로 옮기면 목록에도 바뀐 이름을 보여 준다', async () => {
    const other = { id: 'x1', date: '2025-03-09', memberId: null, donorDisplayName: '무명1', offeringTypeId: 't', amount: 500, createdAt: 'c' } as Donation;
    await transact(async () => ({ writes: [monthWrite('2025-03', [other])], result: 0 }));
    const { result } = renderHook(() => ({ items: useHistoryItems(), actions: useDonationActions() }), { wrapper: AppProviders });
    await act(() => result.current.actions.ensureMonths(['2025-03']));
    let saved!: Donation;
    await act(async () => {
      const batch = await result.current.actions.saveBatch(
        [{ date: '2025-03-02', memberId: null, donorDisplayName: '무명1', familyGroupIdSnapshot: null, offeringTypeId: 't', amount: 1000 }],
        'SEPARATE',
      );
      saved = batch.createdAfter[0];
    });
    expect(result.current.items[0].donorDisplayName).toBe('무명1');
    await act(() => result.current.actions.updateDonation(saved, { ...saved, date: '2025-03-09' }, '날짜를 잘못 입력함'));
    await waitFor(() => expect(result.current.items[0].donorDisplayName).toBe('무명#2'));
  });
  const draft = (date: string, amount: number) => ({ date, memberId: null, donorDisplayName: '무명1', familyGroupIdSnapshot: null, offeringTypeId: 't', amount });

  it('최근 입력을 메모리에 올라온 다른 달로 옮기면 그 달에서 찾아 바뀐 금액을 보여 주고 계속 수정할 수 있다', async () => {
    const { result } = renderHook(() => ({ items: useHistoryItems(), actions: useDonationActions() }), { wrapper: AppProviders });
    await act(() => result.current.actions.ensureMonths(['2025-05', '2025-06']));
    let saved!: Donation;
    await act(async () => {
      saved = (await result.current.actions.saveBatch([draft('2025-05-04', 1000)], 'SEPARATE')).createdAfter[0];
    });
    await act(() => result.current.actions.updateDonation(saved, { ...saved, date: '2025-06-01', amount: 3000 }, '날짜·금액을 잘못 입력함'));
    await waitFor(() => expect(result.current.items[0].lines[0].amount).toBe(3000));
    expect(result.current.items[0].lines[0].donation?.date).toBe('2025-06-01');
  });

  it('최근 입력 하나가 다른 곳에서 삭제돼도, 그 뒤 저장한 내역은 찾고 삭제된 줄은 저장 당시 기록으로 보인다', async () => {
    const { result } = renderHook(() => ({ items: useHistoryItems(), actions: useDonationActions() }), { wrapper: AppProviders });
    await act(() => result.current.actions.ensureMonths(['2025-07', '2025-08']));
    let gone!: Donation;
    await act(async () => {
      gone = (await result.current.actions.saveBatch([draft('2025-07-06', 1000)], 'SEPARATE')).createdAfter[0];
    });
    await act(() => result.current.actions.deleteDonation(gone, '잘못 입력함'));
    for (const [date, amount] of [['2025-08-03', 2000], ['2025-07-13', 4000]] as const) {
      await act(async () => {
        await result.current.actions.saveBatch([draft(date, amount)], 'SEPARATE');
      });
    }
    const items = result.current.items;
    expect(items.map((b) => b.lines.map((l) => [l.amount, l.donation !== null]))).toEqual([[[4000, true]], [[2000, true]], [[1000, false]]]);
  });
});
