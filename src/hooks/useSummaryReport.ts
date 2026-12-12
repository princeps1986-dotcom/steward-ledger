import { useMemo } from 'react';
import { useMemberById, useMembers } from '../contexts/MemberContext';
import { memberOrderKey } from '../services/domain/memberName';
import { useOfferingTypes } from '../contexts/OfferingTypeContext';
import type { Donation } from '../contexts/types';
import { monthOf, withWeekday } from '../services/domain/dates';
import { buildWeeklyMatrix, withoutInactiveMembers } from '../services/domain/weekly';
import { type ReportFilters } from './useReportFilters';

const NO_HIDDEN: ReadonlySet<string> = new Set();

/** 보고서에서 숨기기로 한 헌금 종류의 내역을 뺍니다(화면·인쇄·PDF 저장 공통). */
function withoutTypes<T extends { offeringTypeId: string }>(donations: readonly T[], hidden: ReadonlySet<string>): readonly T[] {
  return hidden.size === 0 ? donations : donations.filter((d) => !hidden.has(d.offeringTypeId));
}

const typesWithout = <T extends { id: string }>(types: readonly T[], hidden: ReadonlySet<string>): readonly T[] =>
  hidden.size === 0 ? types : types.filter((t) => !hidden.has(t.id));

/** 종합 보고서의 [헌금 종류 표시] 선택지: 이 보고서 기간에 쓰였거나 활성인 종류(정렬 순서대로) */
export function useTypeToggleOptions(f: ReportFilters): { id: string; name: string; isActive: boolean }[] {
  const types = useOfferingTypes();
  return useMemo(() => {
    // f.donations는 주별이면 이미 그 주로 걸러져 있고, 분기·연도는 달별 합계에서 씁니다.
    const used = new Set(f.monthSums ? [...f.monthSums.values()].flatMap((m) => [...m.keys()]) : f.donations.map((d) => d.offeringTypeId));
    return types
      .filter((t) => t.isActive || used.has(t.id))
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((t) => ({ id: t.id, name: t.name, isActive: t.isActive }));
  }, [types, f.donations, f.monthSums]);
}

/** 종합 보고서(분기·연도): 헌금 종류 × 월 매트릭스. 달별 합계(f.monthSums)에서 숨긴 종류를 빼고 더합니다. */
export function useSummaryReport(f: ReportFilters, hidden: ReadonlySet<string> = NO_HIDDEN) {
  const types = useOfferingTypes();
  return useMemo(() => {
    const used = new Set<string>();
    const cell = new Map<string, number>();
    const byType = new Map<string, number>();
    const byMonth = new Map<number, number>();
    let total = 0;
    let anonymousTotal = 0;
    let count = 0;
    for (const [ym, sums] of f.monthSums ?? []) {
      const m = monthOf(`${ym}-01`);
      for (const [t, s] of sums) {
        if (hidden.has(t)) continue;
        used.add(t);
        cell.set(`${t}|${m}`, (cell.get(`${t}|${m}`) ?? 0) + s.amount);
        byType.set(t, (byType.get(t) ?? 0) + s.amount);
        byMonth.set(m, (byMonth.get(m) ?? 0) + s.amount);
        total += s.amount;
        anonymousTotal += s.anonymous;
        count += s.count;
      }
    }
    const list: { id: string; name: string }[] = types.filter((t) => !hidden.has(t.id) && (t.isActive || used.has(t.id))).sort((a, b) => a.sortOrder - b.sortOrder);
    // 장부에만 있는 알 수 없는 종류도 줄로 보여 줘야 줄 합계가 총합과 맞습니다(주별 표와 같은 방식).
    const known = new Set(types.map((t) => t.id));
    for (const id of used) if (!known.has(id)) list.push({ id, name: '(삭제된 종류)' });
    return {
      months: f.months,
      rows: list.map((t) => ({
        id: t.id,
        name: t.name,
        cells: f.months.map((m) => cell.get(`${t.id}|${m}`) ?? 0),
        total: byType.get(t.id) ?? 0,
      })),
      monthTotals: f.months.map((m) => byMonth.get(m) ?? 0),
      total,
      count,
      anonymousTotal,
    };
  }, [types, f.monthSums, f.months, hidden]);
}

/** 비활성 성도의 내역을 뺍니다(무명/방문자는 성도가 없으므로 항상 남김). includeInactive면 그대로 돌려줍니다. */
function useDonationsForSummary(donations: readonly Donation[], includeInactive: boolean): readonly Donation[] {
  const members = useMembers();
  return useMemo(() => (includeInactive ? donations : withoutInactiveMembers(donations, members)), [donations, members, includeInactive]);
}

type MemberById = ReturnType<typeof useMemberById>;
// shortcut: 직전 한 번의 결과만 기억합니다. 화면 표와 클라우드 저장용 표(useCloudUpload)가 같은 입력이면 한 번만 계산하게 함. 표를 여러 개 동시에 띄우게 되면 입력별 캐시로 바꾸세요.
let lastMatrix: { key: readonly unknown[]; value: ReturnType<typeof buildWeeklyMatrix> } | null = null;

/** 주별·월별 교차표(성도 × 헌금 종류). 동명이인 순서는 연락처 뒷4자리 → 직분 → id, 이름은 성도의 지금 이름. */
export function weeklyMatrixOf(donations: readonly Donation[], types: Parameters<typeof buildWeeklyMatrix>[1], range: { start: string; end: string }, memberById: MemberById) {
  const key = [donations, types, range, memberById];
  if (lastMatrix && key.every((k, i) => k === lastMatrix!.key[i])) return lastMatrix.value;
  const value = buildWeeklyMatrix(donations, types, range, (id) => memberOrderKey(memberById.get(id)), (id) => memberById.get(id)?.name);
  lastMatrix = { key, value };
  return value;
}

/** 주별 보고서(종합 보고서의 기간 '주별'): 선택 주(일~토)를 헌금 종류 × 성도명 교차표로 집계 */
export function useWeeklyMatrix(f: ReportFilters, hidden: ReadonlySet<string> = NO_HIDDEN, includeInactive = true) {
  const types = useOfferingTypes();
  const range = f.personRange!;
  const donations = useDonationsForSummary(f.donations, includeInactive);
  const memberById = useMemberById();
  return useMemo(() => {
    const matrix = weeklyMatrixOf(withoutTypes(donations, hidden), typesWithout(types, hidden), range, memberById);
    // 주별은 "시작 ~ 종료", 월별은 "YYYY-MM"으로 표시
    const rangeLabel = f.personKind === 'MONTH' ? range.start.slice(0, 7) : f.personKind === 'DAY' ? withWeekday(range.start) : `${withWeekday(range.start)} ~ ${withWeekday(range.end)}`;
    // 고른 종류·성도 때문에 비었는지(내역 자체는 있음) 구별해 빈 화면 문구를 다르게 보여 줍니다.
    const filteredOut = matrix.count === 0 && f.donations.some((d) => d.date >= range.start && d.date <= range.end);
    return { matrix, rangeLabel, hasData: matrix.count > 0, filteredOut };
  }, [donations, types, range, hidden, f.personKind, f.donations, memberById]);
}

/** 종합 보고서에 노출할 내역(숨김 종류 제외)이 하나라도 있는지. 인쇄·PDF 저장 버튼의 활성 조건으로 씁니다. */
export function useHasExportableData(f: ReportFilters, hidden: ReadonlySet<string> = NO_HIDDEN, includeInactive = true): boolean {
  const donations = useDonationsForSummary(f.donations, includeInactive);
  return useMemo(() => {
    // 표(buildWeeklyMatrix)의 건수와 같은 조건: 기간 안이고 숨기지 않은 종류. 표를 한 번 더 만들지 않고 있는지만 봅니다.
    const r = f.personRange;
    if (r) return donations.some((d) => d.date >= r.start && d.date <= r.end && !hidden.has(d.offeringTypeId));
    for (const sums of f.monthSums?.values() ?? []) for (const [t, s] of sums) if (!hidden.has(t) && s.count > 0) return true;
    return false;
  }, [donations, f.monthSums, f.personRange, hidden]);
}
