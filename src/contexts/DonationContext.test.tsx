// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useEffect, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAllData } from '../services/backup/backupService';
import { donationKey, getItem, monthWrite, transact } from '../services/storage/storageService';
import { DonationProvider, useDonationMonths, useDonationSelector, useMonthReader, useMonthVersions } from './DonationContext';
import type { AuditLog, Donation, DonationDraft } from './types';

// 읽기 실패를 흉내 내기 위해 readMonth만 바꿔 끼웁니다(나머지는 실제 저장소 그대로).
const failing = vi.hoisted(() => ({ keys: new Set<string>(), gate: undefined as Promise<void> | undefined, slow: new Map<string, Promise<never>>() }));
vi.mock('../services/storage/storageService', async (orig) => {
  const real = await orig<typeof import('../services/storage/storageService')>();
  return {
    ...real,
    readMonth: (ym: string) => (failing.keys.has(`donations_${ym}`) ? Promise.reject(new Error('읽기 실패')) : (failing.slow.get(ym) ?? real.readMonth(ym).then(async (list) => (await failing.gate, list)))),
  };
});

const wrapper = ({ children }: { children: ReactNode }) => <DonationProvider>{children}</DonationProvider>;
const useAll = () => useDonationSelector((s) => s);
const setup = () => renderHook(() => useAll(), { wrapper });
// 달마다 1건씩 넣은 시험 데이터에서 '연도 3개'에 해당하는 건수 예산
const smallBudget = ({ children }: { children: ReactNode }) => <DonationProvider maxLoadedRows={3}>{children}</DonationProvider>;

const don = (id: string, date: string, memberId: string | null = 'm1', typeId = 't1', amount = 1000): Donation => ({
  id,
  date,
  memberId,
  donorDisplayName: '홍길동',
  familyGroupIdSnapshot: null,
  offeringTypeId: typeId,
  amount,
  createdAt: '2025-01-01T00:00:00.000Z',
});
const draft = (date: string, amount = 1000, typeId = 't1'): DonationDraft => ({
  date,
  memberId: 'm1',
  donorDisplayName: '홍길동',
  familyGroupIdSnapshot: null,
  offeringTypeId: typeId,
  amount,
});

async function seed(byMonth: Record<string, Donation[]>) {
  await transact(async () => ({ writes: Object.entries(byMonth).map(([ym, l]) => monthWrite(ym, l)), result: 0 }));
}

beforeEach(async () => {
  failing.keys.clear();
  failing.gate = undefined;
  failing.slow.clear();
  await resetAllData();
});

describe('DonationContext', () => {
  it('저장하면 그 달의 배열만 바뀌고 다른 달 배열은 같은 객체로 유지된다', async () => {
    await seed({ '2025-01': [don('a', '2025-01-05')], '2025-02': [don('b', '2025-02-02')] });
    const { result } = setup();
    await act(() => result.current.actions.ensureMonths(['2025-01', '2025-02']));
    const jan = result.current.months['2025-01'];
    const feb = result.current.months['2025-02'];
    await act(() => result.current.actions.saveBatch([draft('2025-02-09', 500, 't2')], 'MERGE').then(() => undefined));
    expect(result.current.months['2025-01']).toBe(jan);
    expect(result.current.months['2025-02']).not.toBe(feb);
    expect(result.current.months['2025-02']).toHaveLength(2);
  });

  it('달을 읽는 도중 저장이 커밋되면 다시 읽어 최신 값이 된다', async () => {
    await seed({ '2025-03': [don('a', '2025-03-02')] });
    const { result } = setup();
    await act(async () => {
      const load = result.current.actions.ensureMonths(['2025-03']);
      await result.current.actions.saveBatch([draft('2025-03-09', 300, 't2')], 'MERGE');
      await load;
    });
    await waitFor(() => expect(result.current.months['2025-03']?.map((d) => d.amount).sort((a, b) => a - b)).toEqual([300, 1000]));
  });

  it('복원·초기화(reloadAll) 중에 끝난 옛 읽기 결과는 버려진다', async () => {
    await seed({ '2025-04': [don('a', '2025-04-06')] });
    const { result } = setup();
    await act(async () => {
      const load = result.current.actions.ensureMonths(['2025-04']);
      await result.current.actions.reloadAll();
      await load;
    });
    expect(result.current.months['2025-04']).toBeUndefined();
    // 버려진 뒤에도 다시 불러올 수 있어야 한다.
    await act(() => result.current.actions.ensureMonths(['2025-04']));
    expect(result.current.months['2025-04']).toHaveLength(1);
  });

  it('읽기가 실패해도 다음에 다시 불러올 수 있다', async () => {
    await seed({ '2025-05': [don('a', '2025-05-04')] });
    const { result } = setup();
    failing.keys.add(donationKey('2025-05'));
    await act(() => result.current.actions.ensureMonths(['2025-05']));
    expect(result.current.months['2025-05']).toBeUndefined();
    expect(result.current.failedMonths['2025-05']).toBe(true); // 빈 달(0원)이 아니라 실패로 알 수 있음
    failing.keys.clear();
    await act(() => result.current.actions.ensureMonths(['2025-05']));
    expect(result.current.months['2025-05']).toHaveLength(1);
    expect(result.current.failedMonths['2025-05']).toBeUndefined();
  });

  it('읽는 사이 저장이 있어 다시 읽다가 실패하면 옛 목록을 쓰지 않고 실패로 알린다', async () => {
    await seed({ '2025-05': [don('a', '2025-05-04')] });
    const { result } = setup();
    let open = () => {};
    failing.gate = new Promise((ok) => (open = ok));
    await act(async () => {
      const load = result.current.actions.ensureMonths(['2025-05']);
      await result.current.actions.saveBatch([draft('2025-05-11', 300, 't2')], 'MERGE');
      failing.keys.add(donationKey('2025-05'));
      open();
      await load;
    });
    expect(result.current.months['2025-05']).toBeUndefined();
    expect(result.current.failedMonths['2025-05']).toBe(true);
  });

  it('여러 달을 읽는 중 한 달이 실패하고 다른 달은 다시 읽어야 하면, 둘 다 실패로 알리고 다시 불러올 수 있다', async () => {
    await seed({ '2025-01': [don('a', '2025-01-05')], '2025-02': [don('b', '2025-02-02')] });
    const { result } = setup();
    let fail = () => {};
    failing.slow.set('2025-02', new Promise((_, no) => (fail = () => no(new Error('읽기 실패')))));
    await act(async () => {
      const load = result.current.actions.ensureMonths(['2025-01', '2025-02']);
      await new Promise((ok) => setTimeout(ok, 50)); // 1월 읽기가 끝난 뒤에 저장되게
      await result.current.actions.saveBatch([draft('2025-01-12', 300, 't2')], 'MERGE');
      fail();
      await load;
    });
    expect(result.current.failedMonths).toMatchObject({ '2025-01': true, '2025-02': true });
    failing.slow.clear();
    await act(() => result.current.actions.ensureMonths(['2025-01', '2025-02']));
    expect(result.current.months['2025-01']).toHaveLength(2);
    expect(result.current.months['2025-02']).toHaveLength(1);
    expect(result.current.failedMonths).toEqual({});
  });

  it('수정으로 달·연도를 옮기면 두 달이 함께 갱신되고 새 연도에 이력이 남는다', async () => {
    const orig = don('a', '2025-12-28');
    await seed({ '2025-12': [orig] });
    const { result } = setup();
    await act(() => result.current.actions.ensureMonths(['2025-12', '2026-01']));
    await act(() => result.current.actions.updateDonation(orig, { ...orig, date: '2026-01-04' }, '날짜 정정'));
    expect(result.current.months['2025-12']).toHaveLength(0);
    expect(result.current.months['2026-01']?.map((d) => d.id)).toEqual(['a']);
    const logs = (await getItem<AuditLog[]>('audit_logs_2026')) ?? [];
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ action: 'UPDATE', reason: '날짜 정정' });
    await waitFor(() => expect(result.current.years).toEqual(['2026']));
  });

  it('불러온 연도의 이력에는 수정·삭제 이력이 화면 상태에도 바로 덧붙는다', async () => {
    const a = don('a', '2025-03-02');
    const b = don('b', '2025-03-09');
    await seed({ '2025-03': [a, b] });
    const { result } = setup();
    await act(() => result.current.actions.ensureMonths(['2025-03']));
    await act(() => result.current.actions.ensureAuditYear('2025'));
    expect(result.current.audits['2025']).toEqual([]);
    await act(() => result.current.actions.updateDonation(a, { ...a, amount: 2000 }, '금액 오기입'));
    await act(() => result.current.actions.deleteDonation(b, '중복 입력 삭제'));
    expect(result.current.audits['2025']?.map((l) => l.action)).toEqual(['UPDATE', 'DELETE']);
    expect((await getItem<AuditLog[]>('audit_logs_2025'))?.map((l) => l.action)).toEqual(['UPDATE', 'DELETE']);
  });

  it('이력을 내리면 메모리에서 빠지고, 다시 부르면 저장된 최신 이력을 읽는다', async () => {
    const a = don('a', '2025-03-02');
    await seed({ '2025-03': [a] });
    const { result } = setup();
    await act(() => result.current.actions.ensureMonths(['2025-03']));
    await act(() => result.current.actions.ensureAuditYear('2025'));
    act(() => result.current.actions.releaseAudits());
    expect(result.current.audits).toEqual({});
    // 내린 동안의 수정 이력은 화면 상태에 덧붙지 않고, 다시 읽을 때 저장소에서 가져옵니다.
    await act(() => result.current.actions.updateDonation(a, { ...a, amount: 2000 }, '금액 오기입'));
    expect(result.current.audits['2025']).toBeUndefined();
    await act(() => result.current.actions.ensureAuditYear('2025'));
    expect(result.current.audits['2025']?.map((l) => l.action)).toEqual(['UPDATE']);
  });

  it('수정으로 같은 날짜·성도·종류의 다른 내역과 겹치게 되면 거절하고 아무것도 바꾸지 않는다', async () => {
    const a = don('a', '2025-03-02', 'm1', 't1');
    const b = don('b', '2025-03-02', 'm1', 't2');
    await seed({ '2025-03': [a, b] });
    const { result } = setup();
    await act(() => result.current.actions.ensureMonths(['2025-03']));
    await expect(result.current.actions.updateDonation(b, { ...b, offeringTypeId: 't1' }, '종류 오기입')).rejects.toThrow('이미 있습니다');
    expect(result.current.months['2025-03']?.map((d) => d.offeringTypeId).sort()).toEqual(['t1', 't2']);
    expect(await getItem<AuditLog[]>('audit_logs_2025')).toBeFalsy();
  });

  it('금액만 고치는 수정과 무명 내역의 수정은 겹침 검사에 걸리지 않는다', async () => {
    const a = don('a', '2025-03-02', 'm1', 't1');
    const x = don('x', '2025-03-02', null, 't1');
    const y = don('y', '2025-03-02', null, 't2');
    await seed({ '2025-03': [a, x, y] });
    const { result } = setup();
    await act(() => result.current.actions.ensureMonths(['2025-03']));
    await act(() => result.current.actions.updateDonation(a, { ...a, amount: 2000 }, '금액 오기입'));
    await act(() => result.current.actions.updateDonation(y, { ...y, offeringTypeId: 't1' }, '종류 오기입'));
    expect(result.current.months['2025-03']?.find((d) => d.id === 'a')?.amount).toBe(2000);
    expect(result.current.months['2025-03']?.find((d) => d.id === 'y')?.offeringTypeId).toBe('t1');
  });

  it('저장한 새 내역을 다른 달로 옮겼다면 복구하기를 막아 그 수정이 사라지지 않는다', async () => {
    const { result } = setup();
    await act(() => result.current.actions.ensureMonths(['2025-06', '2025-07']));
    await act(async () => {
      await result.current.actions.saveBatch([draft('2025-06-08')], 'MERGE');
    });
    const created = result.current.months['2025-06']![0];
    await act(() => result.current.actions.updateDonation(created, { ...created, date: '2025-07-06' }, '이동'));
    expect(result.current.months['2025-07']).toHaveLength(1);
    await act(async () => {
      await expect(result.current.actions.undoLast()).rejects.toThrow('수정된 내역');
    });
    expect(result.current.months['2025-07']).toHaveLength(1);
    expect(result.current.history).toHaveLength(1);
  });

  it('저장한 새 내역의 금액을 고쳤다면 복구하기를 막는다', async () => {
    const { result } = setup();
    await act(() => result.current.actions.ensureMonths(['2025-06']));
    await act(async () => {
      await result.current.actions.saveBatch([draft('2025-06-08', 50000)], 'MERGE');
    });
    const created = result.current.months['2025-06']![0];
    await act(() => result.current.actions.updateDonation(created, { ...created, amount: 60000 }, '금액 오기입'));
    await act(async () => {
      await expect(result.current.actions.undoLast()).rejects.toThrow('수정된 내역');
    });
    expect(result.current.months['2025-06']![0].amount).toBe(60000);
  });

  it('저장한 새 내역을 고치지 않았다면 복구하기로 지워진다', async () => {
    const { result } = setup();
    await act(() => result.current.actions.ensureMonths(['2025-06']));
    await act(async () => {
      await result.current.actions.saveBatch([draft('2025-06-08')], 'MERGE');
    });
    expect(result.current.months['2025-06']).toHaveLength(1);
    await act(async () => {
      await result.current.actions.undoLast();
    });
    expect(result.current.months['2025-06']).toHaveLength(0);
  });

  it('합산한 내역을 저장 뒤 수정했다면 복구하기를 막아 그 수정이 사라지지 않는다', async () => {
    await seed({ '2025-03': [don('a', '2025-03-02', 'm1', 't1', 50000)] });
    const { result } = setup();
    await act(() => result.current.actions.ensureMonths(['2025-03']));
    await act(async () => {
      await result.current.actions.saveBatch([draft('2025-03-02', 10000)], 'MERGE');
    });
    const merged = result.current.months['2025-03']!.find((x) => x.id === 'a')!;
    expect(merged.amount).toBe(60000);
    await act(() => result.current.actions.updateDonation(merged, { ...merged, amount: 65000 }, '금액 오기입'));
    await act(async () => {
      await expect(result.current.actions.undoLast()).rejects.toThrow('수정된 내역');
    });
    expect(result.current.months['2025-03']!.find((x) => x.id === 'a')!.amount).toBe(65000);
  });

  it('합산한 내역을 고치지 않았다면 복구하기로 합산 전 금액이 된다', async () => {
    await seed({ '2025-03': [don('a', '2025-03-02', 'm1', 't1', 50000)] });
    const { result } = setup();
    await act(() => result.current.actions.ensureMonths(['2025-03']));
    await act(async () => {
      await result.current.actions.saveBatch([draft('2025-03-02', 10000)], 'MERGE');
    });
    await act(async () => {
      await result.current.actions.undoLast();
    });
    expect(result.current.months['2025-03']!.find((x) => x.id === 'a')!.amount).toBe(50000);
  });

  it('건수 예산을 넘으면 오래 쓰지 않은 연도부터 내려가 메모리에는 예산 안의 연도만 남는다', async () => {
    const data: Record<string, Donation[]> = {};
    for (const y of ['2021', '2022', '2023', '2024', '2025']) data[`${y}-01`] = [don(`d${y}`, `${y}-01-03`)];
    await seed(data);
    const { result } = renderHook(() => useAll(), { wrapper: smallBudget });
    for (const y of ['2021', '2022', '2023', '2024', '2025']) await act(() => result.current.actions.ensureYear(y));
    expect([...new Set(Object.keys(result.current.months).map((m) => m.slice(0, 4)))]).toEqual(['2023', '2024', '2025']);
  });

  it('화면이 사용 중인 연도는 한도를 넘어도 내려가지 않는다', async () => {
    const data: Record<string, Donation[]> = {};
    for (const y of ['2021', '2022', '2023', '2024']) data[`${y}-01`] = [don(`d${y}`, `${y}-01-03`)];
    await seed(data);
    const { result } = renderHook(() => useAll(), { wrapper: smallBudget });
    let unpin = () => undefined as void;
    await act(async () => {
      unpin = result.current.actions.pinMonths(['2021-01']);
      for (const y of ['2021', '2022', '2023', '2024']) await result.current.actions.ensureYear(y);
    });
    const years = new Set(Object.keys(result.current.months).map((m) => m.slice(0, 4)));
    // 사용 중인 2021은 유지하고, 나머지에서 가장 오래 쓰지 않은 2022가 내려가 총 3개 연도가 남는다.
    expect([...years].sort()).toEqual(['2021', '2023', '2024']);
    await act(async () => unpin());
    await act(() => result.current.actions.ensureYear('2022')); // 사용 중이 아니게 된 연도는 이제 한도에 따라 내려갈 수 있다
    const after = new Set(Object.keys(result.current.months).map((m) => m.slice(0, 4)));
    expect(after.size).toBe(3);
    expect(after.has('2022')).toBe(true);
  });

  it('useDonationMonths는 달을 불러오고 다른 달에 저장해도 같은 배열을 돌려준다', async () => {
    await seed({ '2025-08': [don('a', '2025-08-03')] });
    const { result } = renderHook(() => ({ list: useDonationMonths(['2025-08']), s: useAll() }), { wrapper });
    await waitFor(() => expect(result.current.list).toHaveLength(1));
    const before = result.current.list;
    await act(async () => {
      await result.current.s.actions.saveBatch([draft('2025-09-07')], 'MERGE');
    });
    expect(result.current.list).toBe(before);
  });

  it('useMonthReader는 메모리에 올라온 달은 그 배열을 그대로, 없는 달은 저장소에서 읽고, 저장 뒤에는 바뀐 배열을 준다', async () => {
    await seed({ '2025-08': [don('a', '2025-08-03')], '2025-09': [don('b', '2025-09-07')] });
    const { result } = renderHook(() => ({ read: useMonthReader(), s: useAll() }), { wrapper });
    const read = result.current.read;
    await act(() => result.current.s.actions.ensureMonths(['2025-08']));
    expect(await read('2025-08')).toBe(result.current.s.months['2025-08']);
    expect((await read('2025-09')).map((d) => d.id)).toEqual(['b']);
    await act(() => result.current.s.actions.saveBatch([draft('2025-08-10', 700)], 'MERGE').then(() => undefined));
    expect(result.current.read).toBe(read); // 함수는 늘 같아 effect가 다시 돌지 않음
    expect(await read('2025-08')).toHaveLength(2);
  });

  it('useMonthReader만 쓰는 컴포넌트는 달을 불러오거나 저장해도 다시 렌더되지 않는다', async () => {
    await seed({ '2025-08': [don('a', '2025-08-03')] });
    const saver: { s?: ReturnType<typeof useAll> } = {};
    const Saver = () => {
      saver.s = useAll();
      return null;
    };
    const w = ({ children }: { children: ReactNode }) => (
      <DonationProvider>
        <Saver />
        {children}
      </DonationProvider>
    );
    let commits = 0;
    const { result } = renderHook(() => {
      useEffect(() => {
        commits++;
      });
      return useMonthReader();
    }, { wrapper: w });
    const before = commits;
    await act(() => saver.s!.actions.ensureMonths(['2025-08']));
    await act(async () => {
      await saver.s!.actions.saveBatch([draft('2025-08-10')], 'MERGE');
    });
    expect(commits).toBe(before);
    expect(await result.current('2025-08')).toBe(saver.s!.months['2025-08']); // 그래도 읽으면 최신 배열
  });

  it('useDonationMonths만 쓰는 컴포넌트는 메모리에 올라간 다른 달에 저장해도 다시 렌더되지 않는다', async () => {
    await seed({ '2025-08': [don('a', '2025-08-03')], '2025-09': [don('b', '2025-09-07')] });
    const saver: { s?: ReturnType<typeof useAll> } = {};
    const Saver = () => {
      saver.s = useAll();
      return null;
    };
    const w = ({ children }: { children: ReactNode }) => (
      <DonationProvider>
        <Saver />
        {children}
      </DonationProvider>
    );
    // 실제로 커밋된 렌더만 셉니다(use-context-selector가 값 비교 후 버리는 렌더는 제외).
    let commits = 0;
    const { result } = renderHook(() => {
      useEffect(() => {
        commits++;
      });
      return useDonationMonths(['2025-08']);
    }, { wrapper: w });
    await waitFor(() => expect(result.current).toHaveLength(1));
    await act(() => saver.s!.actions.ensureMonths(['2025-09']));
    const before = commits;
    await act(async () => {
      await saver.s!.actions.saveBatch([draft('2025-09-14')], 'MERGE');
    });
    expect(saver.s!.months['2025-09']).toHaveLength(2);
    expect(commits).toBe(before);
    // 같은 달에 저장하면 반영된다
    await act(async () => {
      await saver.s!.actions.saveBatch([draft('2025-08-10', 1000, 't2')], 'MERGE');
    });
    expect(result.current).toHaveLength(2);
  });

  it('달을 비우면 연도 목록에서 사라지고, 연도 목록은 마지막 읽기 결과를 따른다', async () => {
    const only = don('a', '2025-10-05');
    await seed({ '2025-10': [only] });
    const { result } = setup();
    await waitFor(() => expect(result.current.years).toEqual(['2025']));
    await act(() => result.current.actions.deleteDonation(only, '삭제'));
    await waitFor(() => expect(result.current.years).toEqual([]));
  });
});

describe('monthVersions', () => {
  it('bumps the version of a month on save even when that month is not loaded in memory', async () => {
    const { result } = renderHook(() => ({ s: useAll(), v: useMonthVersions() }), { wrapper });
    expect(result.current.v['2025-09']).toBeUndefined();
    await act(async () => {
      await result.current.s.actions.saveBatch([draft('2025-09-07')], 'MERGE');
    });
    expect(result.current.v['2025-09']).toBe(1);
    expect(result.current.v['2025-10']).toBeUndefined();
  });
});

describe('무명 자동 번호', () => {
  it('그 달을 메모리에 올리기 전에 저장해도 그날 저장소 내역과 겹치지 않는 번호로 저장한다', async () => {
    const anon = (id: string, name: string): Donation => ({ ...don(id, '2025-03-02', null), donorDisplayName: name });
    await seed({ '2025-03': [anon('a1', '무명1'), anon('a2', '무명2'), anon('a3', '무명3')] });
    const { result } = setup(); // 2025-03은 불러오지 않아 화면의 자동 번호는 '무명1'
    let batch!: Awaited<ReturnType<typeof result.current.actions.saveBatch>>;
    await act(async () => {
      batch = await result.current.actions.saveBatch([{ ...draft('2025-03-02'), memberId: null, donorDisplayName: '무명1' }], 'SEPARATE');
    });
    expect(batch.donorDisplayName).toBe('무명#4');
    expect(batch.createdAfter[0].donorDisplayName).toBe('무명#4');
  });

  it('무명 내역의 날짜를 이미 같은 번호가 있는 날로 옮기면 그날의 다음 번호로 바꾼다', async () => {
    const anon = (id: string, date: string, name: string): Donation => ({ ...don(id, date, null), donorDisplayName: name });
    const moving = anon('m1', '2025-03-02', '무명1');
    await seed({ '2025-03': [moving, anon('x1', '2025-03-09', '무명1'), anon('x2', '2025-03-09', '무명2')] });
    const { result } = setup();
    await act(() => result.current.actions.ensureMonths(['2025-03']));
    await act(() => result.current.actions.updateDonation(moving, { ...moving, date: '2025-03-09' }, '날짜를 잘못 입력함'));
    const moved = result.current.months['2025-03'].find((d) => d.id === 'm1')!;
    expect(moved.date).toBe('2025-03-09');
    expect(moved.donorDisplayName).toBe('무명#3');
  });
});
