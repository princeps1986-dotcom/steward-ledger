// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { AppProviders } from '../contexts/AppProviders';
import { useDonationActions } from '../contexts/DonationContext';
import { useMemberActions, useMembers } from '../contexts/MemberContext';
import { EMPTY_MEMBER_DRAFT } from '../services/domain/memberRules';
import { db } from '../services/storage/db';
import { readMonth } from '../services/storage/storageService';
import { usePersonalReport } from './usePersonalReport';
import { useReportFilters } from './useReportFilters';
import { useSummaryReport } from './useSummaryReport';

it('헌금을 고친 뒤 다시 읽지 못하면 고치기 전 금액을 보여 주지 않고 실패로 알리며, 다시 읽히면 새 금액을 보여 준다', async () => {
  const { result } = renderHook(
    () => {
      const f = useReportFilters();
      return { f, personal: usePersonalReport(f), year: useSummaryReport(f), actions: useDonationActions(), members: useMembers(), memberActions: useMemberActions() };
    },
    { wrapper: AppProviders },
  );
  const now = () => ({ year: result.current.year.total, yearFailed: result.current.f.loadFailed, personal: result.current.personal.total, personalFailed: result.current.personal.failed });
  await act(() => result.current.memberActions.saveMember({ ...EMPTY_MEMBER_DRAFT, name: '김철수', phoneLast4: '1234' }));
  const m = result.current.members[0];
  const date = `${result.current.f.year}-03-01`;
  await act(async () => void (await result.current.actions.saveBatch([{ date, memberId: m.id, donorDisplayName: m.name, familyGroupIdSnapshot: null, offeringTypeId: 't', amount: 30_000 }], 'SEPARATE')));
  act(() => {
    result.current.f.setPeriodType('YEAR');
    result.current.personal.select(m.id);
  });
  await waitFor(() => expect(now()).toEqual({ year: 30_000, yearFailed: false, personal: 30_000, personalFailed: false }), { timeout: 4000 });

  const edit = async (amount: number, readable: boolean) => {
    const [d] = await readMonth(date.slice(0, 7));
    const where = db.donations.where.bind(db.donations);
    let broken = false;
    const spy = vi.spyOn(db.donations, 'where').mockImplementation(((key: string) => {
      if (broken) throw new Error('읽기 실패');
      return where(key);
    }) as typeof db.donations.where);
    await act(async () => {
      await result.current.actions.updateDonation(d, { ...d, amount }, '금액 잘못 입력');
      broken = !readable;
    });
    return spy;
  };
  const spy = await edit(50_000, false);
  await waitFor(() => expect(now()).toEqual({ year: 0, yearFailed: true, personal: 0, personalFailed: true }), { timeout: 4000 });
  spy.mockRestore();
  (await edit(60_000, true)).mockRestore();
  await waitFor(() => expect(now()).toEqual({ year: 60_000, yearFailed: false, personal: 60_000, personalFailed: false }), { timeout: 4000 });
});
