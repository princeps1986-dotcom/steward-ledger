import { useEffect, useMemo, useState } from 'react';
import { useDonationEpoch, useMonthVersions } from '../contexts/DonationContext';
import { useNameTag } from './useNameTag';
import { useOfferingTypeById } from '../contexts/OfferingTypeContext';
import { formatWon } from '../services/domain/amount';
import { ListPager } from '../services/domain/listPager';
import { readMonth } from '../services/storage/storageService';
import { formatDateTime } from '../services/domain/dates';
import type { MonthSums } from '../services/domain/periodSummary';
import { useDebouncedValue, type ReportFilters } from './useReportFilters';

/** 입력 시각(한국 시간). 복원 검사가 createdAt은 확인하지 않아, 없거나 읽을 수 없는 값은 빈 칸으로 둡니다. */
function enteredAtOf(createdAt: string): string {
  try {
    return formatDateTime(createdAt);
  } catch {
    return '';
  }
}

/** 달별 합계(종류별)를 건수·금액 하나로 더합니다. */
function addSums(sums: Iterable<MonthSums>): { count: number; total: number } {
  let count = 0;
  let total = 0;
  for (const m of sums) {
    for (const s of m.values()) {
      count += s.count;
      total += s.amount;
    }
  }
  return { count, total };
}

/**
 * 전체 입력 내역 탭: 현재 보고서 기간의 모든 헌금 내역(무명/방문자 포함)을 최신순으로, 이름으로 거를 수 있음.
 * 기간 전체를 메모리에 올리지 않고 달 단위로 읽습니다(ListPager): 달마다 건수·합계만 구해 두고, 화면에 보이는 행의 달만 읽습니다.
 */
export function useDonationListReport(f: ReportFilters) {
  const typeById = useOfferingTypeById();
  const tagOf = useNameTag(true);
  const versions = useMonthVersions();
  const epoch = useDonationEpoch();
  const [query, setQuery] = useState('');
  const [, setTick] = useState(0);
  const [done, setDone] = useState(false);
  // 기간의 어느 달을 읽지 못하면 건수·합계에서 그 달이 빠지므로, 화면이 알릴 수 있게 표시합니다.
  const [failed, setFailed] = useState(false);
  // 입력 칸은 바로 반영하고, 달들을 다시 거르는 계산은 입력이 잠시 멈춘 뒤에 합니다.
  const appliedQuery = useDebouncedValue(query, 350);
  const pager = useMemo(() => new ListPager(readMonth, undefined, () => setTick((t) => t + 1), () => setFailed(true)), []);
  const { listMonths, listRange } = f;
  const versionKey = listMonths.map((ym) => `${versions[ym] ?? 0}:${epoch}`).join(',');
  const rangeStart = listRange?.start ?? '';
  const rangeEnd = listRange?.end ?? '';
  // 분기·연도에서 검색어가 없으면 종합 보고서가 구한 달별 합계로 건수·합계를 바로 보여 줍니다(달을 읽는 동안 숫자가 올라가지 않게).
  // 이때 달마다 건수는 합계에서 알 수 있으므로 기간의 달을 모두 다시 읽지 않고, 화면에 보이는 행의 달만 읽습니다.
  const noQuery = appliedQuery.replace(/\s/g, '') === '';
  const sums = noQuery ? f.monthSums : null;
  // 합계를 구하는 중이면(연도·기간을 막 바꿈) 달을 직접 읽지 않고 합계를 기다립니다. 합계를 못 구하면 pending이 풀려 직접 읽습니다.
  const waitSums = noQuery && !sums && f.pending;
  useEffect(() => {
    let stop = false;
    setDone(false);
    setFailed(false);
    if (waitSums) return;
    const range = rangeStart ? { start: rangeStart, end: rangeEnd } : null;
    const keys = versionKey.split(',');
    const known = sums
      ? (ym: string) => {
          const m = sums.get(ym);
          return m ? addSums([m]) : undefined;
        }
      : undefined;
    void pager
      .refresh(listMonths, (ym) => keys[listMonths.indexOf(ym)], { query: appliedQuery, range }, () => stop, known)
      .catch(() => {
        if (!stop) setFailed(true); // 읽기 실패: 읽은 달까지만 보이므로 알립니다(데이터·조건이 바뀌면 다시 시도).
      })
      .then(() => !stop && setDone(true));
    return () => {
      stop = true;
    };
  }, [pager, listMonths, versionKey, appliedQuery, rangeStart, rangeEnd, sums, waitSums]);
  const rowAt = (i: number) => {
    const d = pager.rowAt(listMonths, i);
    return {
      donation: d,
      typeName: d ? typeById.get(d.offeringTypeId)?.name ?? '(삭제된 종류)' : '',
      amountLabel: d ? formatWon(d.amount) : '',
      enteredAt: d ? enteredAtOf(d.createdAt) : '',
      tag: d ? tagOf(d.memberId) : null,
    };
  };
  if (sums) return { query, setQuery, ...addSums(sums.values()), rowAt, loading: false, failed };
  return { query, setQuery, count: pager.count, total: pager.total, rowAt, loading: !done, failed };
}
