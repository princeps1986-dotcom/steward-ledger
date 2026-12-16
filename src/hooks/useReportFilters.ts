import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { reportReadFailure } from '../services/errorMessage';
import { useDonationEpoch, useDonationMonths, useDonationYears, useMonthReader, useMonthsLoadFailed, useMonthsLoading, useMonthVersions } from '../contexts/DonationContext';
import { AUDIT_KEY_RE, listAuditKeys } from '../services/storage/storageService';
import { sumMonth, type MonthSums } from '../services/domain/periodSummary';
import { monthRangeOf, shiftDay, shiftWeek, weekRangeOf } from '../services/domain/calendar';
import { isValidDateString, lastSunday, seoulNow, monthsOfPeriod, periodLabel, withWeekday, type PeriodType } from '../services/domain/dates';
import { type FamilyBasis } from '../services/domain/family';

export type ReportTab = 'SUMMARY' | 'LIST' | 'PERSONAL' | 'AUDIT';

/** 선택이 바뀐 뒤 이 시간(ms) 동안 더 바뀌지 않아야 보고서를 새로 계산합니다. */
export const REPORT_DELAY_MS = 250;

/** 값이 바뀐 뒤 delay 동안 더 바뀌지 않으면 그 값을 돌려줍니다(그동안은 이전 값). */
export function useDebouncedValue<T>(value: T, delay: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    if (v === value) return;
    const id = window.setTimeout(() => setV(value), delay);
    return () => window.clearTimeout(id);
  }, [value, v, delay]);
  return v;
}

/** 보고서 공통 필터: 연도 + 기간(연/분기/월/주) + 합산 기준 */
const NO_MONTHS: string[] = [];

/** 달별 변경 횟수와 epoch로 만든 달의 버전 문자열(달이 바뀌었는지 비교용) */
export function useMonthVersionKey(yms: readonly string[]): string {
  const versions = useMonthVersions();
  const epoch = useDonationEpoch();
  return yms.map((ym) => `${versions[ym] ?? 0}:${epoch}`).join(',');
}

/**
 * 달마다 헌금 종류별 합계만 구합니다(분기·연도 요약용). 내역은 한 달씩 읽어 합계로 줄인 뒤 버리므로 메모리에 쌓이지 않고(이미 메모리에 올라온 달은 그대로 씀),
 * 구한 합계는 달의 버전과 함께 기억해 두어 연도를 바꿨다 돌아오거나 저장한 뒤에도 바뀐 달만 다시 읽습니다.
 * yms 전체를 다 구한 뒤에 한 번에 바뀌며, 다른 달 목록을 구하는 동안은 sums가 null(loading)입니다.
 */
function useMonthSums(yms: readonly string[]): { sums: ReadonlyMap<string, MonthSums> | null; loading: boolean; failed: boolean } {
  const key = yms.join(',');
  const versionKey = useMonthVersionKey(yms);
  const readMonth = useMonthReader();
  const cache = useRef(new Map<string, { version: string; sums: MonthSums }>());
  const [result, setResult] = useState<{ key: string; sums: ReadonlyMap<string, MonthSums> } | null>(null);
  const [failedKey, setFailedKey] = useState('');
  useEffect(() => {
    if (!key) return;
    let stop = false;
    const list = key.split(',');
    const vs = versionKey.split(',');
    void (async () => {
      const out = new Map<string, MonthSums>();
      for (const [i, ym] of list.entries()) {
        const hit = cache.current.get(ym);
        if (hit?.version === vs[i]) {
          out.set(ym, hit.sums);
          continue;
        }
        const sums = sumMonth(await readMonth(ym));
        if (stop) return;
        cache.current.set(ym, { version: vs[i], sums });
        out.set(ym, sums);
      }
      if (stop) return;
      setResult({ key, sums: out });
      setFailedKey('');
    })().catch(() => {
      if (!stop) setFailedKey(`${key}#${versionKey}`); // 읽기 실패: '불러오는 중'을 끝내고 알립니다(기간·데이터가 바뀌면 다시 시도).
    });
    return () => {
      stop = true;
    };
  }, [key, versionKey, readMonth]);
  // 앞서 구한 합계가 있어도 다시 읽기에 실패했으면 실패입니다(고치기 전 금액을 맞는 것처럼 보여 주지 않게).
  const failed = !!key && failedKey === `${key}#${versionKey}`;
  const ready = !!key && result?.key === key && !failed;
  return { sums: ready ? result!.sums : null, loading: !!key && !ready && !failed, failed };
}

/** loadData가 false이면 이 화면은 보고서 기간의 헌금을 메모리에 올리지 않습니다(전체 입력 내역 탭은 달 단위로 직접 읽음). */
export function useReportFilters(loadData = true) {
  const years = useDonationYears();
  const currentYear = String(seoulNow().getFullYear());
  const [selYear, setYear] = useState(currentYear);
  // 보고서 화면에 들어오면 가장 최근의 지난 주일(오늘이 주일이면 오늘)이 속한 주(일~토)의 주별 보고서를 기본으로 보여 줍니다.
  const [selPeriodType, setPeriodTypeState] = useState<PeriodType>('WEEK');
  const [selPeriodValue, setPeriodValue] = useState(1);
  const [basis, setBasis] = useState<FamilyBasis>('CURRENT');

  // 주별: 가장 최근의 지난 주일이 기본 선택. 마지막 유효 날짜를 기준으로 집계합니다.
  const [weekText, setWeekText] = useState(() => lastSunday());
  const [selWeekBase, setWeekBase] = useState(weekText);

  // 선택 칸(연도·기간·주)은 바로 바뀌지만, 보고서 계산·표시는 선택이 잠시(REPORT_DELAY_MS) 멈춘 뒤에 합니다.
  // 주 이동 등을 연타할 때 중간 보고서를 매번 계산하지 않기 위함입니다.
  // 주별은 같은 주(일~토) 안에서 날짜만 바꿔도 보고서가 같으므로, 기준 날짜를 그 주의 시작일로 맞춰 다시 계산하지 않게 합니다.
  const weekKey = selPeriodType === 'WEEK' ? weekRangeOf(selWeekBase).start : selWeekBase;
  const selection = useMemo(
    () => ({ year: selYear, periodType: selPeriodType, periodValue: selPeriodValue, weekBase: weekKey }),
    [selYear, selPeriodType, selPeriodValue, weekKey],
  );
  const applied = useDebouncedValue(selection, REPORT_DELAY_MS);
  const pending = applied !== selection;
  const { year, periodType, periodValue, weekBase } = applied;
  const isWeek = periodType === 'WEEK';
  const isDay = periodType === 'DAY';
  const isRange = isWeek || isDay; // 날짜 범위(주·하루)로 거르는 보고서
  // 주별은 그 날짜가 속한 주(일~토), 일별은 그 하루(시작=종료). 이 범위가 주별·일별 보고서의 집계 기간입니다.
  const week = useMemo(() => (isDay ? { start: weekBase, end: weekBase } : weekRangeOf(weekBase)), [isDay, weekBase]);
  const monthRange = useMemo(() => monthRangeOf(year, periodValue), [year, periodValue]);

  const months = useMemo(() => monthsOfPeriod(periodType, periodValue), [periodType, periodValue]);
  // 이 보고서가 쓰는 달('YYYY-MM')만 메모리로 불러옵니다: 주별은 시작·종료일이 속한 달(1~2개), 월·분기·연도는 그 기간의 달들.
  const neededMonths = useMemo(
    () => (isRange ? [...new Set([week.start.slice(0, 7), week.end.slice(0, 7)])] : months.map((m) => `${year}-${String(m).padStart(2, '0')}`)),
    [isRange, week, months, year],
  );
  // 분기·연도 요약은 내역을 메모리에 올리지 않고 달마다 합계만 구합니다(연 수십만 건에서도 메모리가 작음).
  // 개인별 탭은 색인으로 직접 읽으므로 이 기간의 내역이 필요 없습니다.
  // 합계는 전체 입력 내역 탭(loadData=false)에서도 구해 그 탭의 건수·합계를 바로 보여 줍니다(내역은 메모리에 올리지 않음).
  const summaryMode = !isRange && periodType !== 'MONTH';
  const sourceMonths = loadData && !summaryMode ? neededMonths : NO_MONTHS;
  const source = useDonationMonths(sourceMonths);
  const sourceFailed = useMonthsLoadFailed(sourceMonths);
  // 달을 처음 읽거나 메모리에서 내려가 다시 읽는 동안은 보고서가 비어 보이므로 "불러오는 중"으로 칩니다.
  const sourceLoading = useMonthsLoading(sourceMonths);
  const monthSums = useMonthSums(summaryMode ? neededMonths : NO_MONTHS);
  const listMonths = useMemo(() => [...neededMonths].sort().reverse(), [neededMonths]); // 전체 입력 내역 탭이 직접 읽는 달(최신 달부터)

  // 헌금을 모두 지운 해도 수정·삭제 이력은 남으므로, 이력이 있는 연도도 고를 수 있게 합니다(헌금 연도 목록이 바뀌면 다시 확인).
  const [auditYears, setAuditYears] = useState<string[]>([]);
  useEffect(() => {
    let stop = false;
    void listAuditKeys()
      .then((keys) => !stop && setAuditYears(keys.map((k) => AUDIT_KEY_RE.exec(k)![1])))
      .catch(reportReadFailure('이력이 있는 연도 목록을'));
    return () => {
      stop = true;
    };
  }, [years]);
  const yearOptions = useMemo(() => [...new Set([...years, ...auditYears, currentYear])].sort().reverse(), [years, auditYears, currentYear]);
  // 월·분기·연도는 불러온 달이 곧 그 기간이므로 그대로 쓰고(다른 달에 저장해도 배열이 바뀌지 않음), 주별만 날짜로 거릅니다.
  const donations = useMemo(() => (isRange ? source.filter((d) => d.date >= week.start && d.date <= week.end) : source), [isRange, week, source]);

  // 이전/다음 주를 빠르게 연타해도 매번 직전 선택에서 이어 가도록 최신 선택 주를 ref에도 즉시 기록합니다.
  const latestWeek = useRef(selWeekBase);
  const moveWeek = useCallback((d: string) => {
    latestWeek.current = d;
    setWeekText(d);
    setWeekBase(d);
  }, []);
  const setWeekDate = useCallback((v: string) => {
    setWeekText(v);
    if (isValidDateString(v)) {
      latestWeek.current = v;
      setWeekBase(v);
    }
  }, []);

  const setPeriodType = useCallback(
    (t: PeriodType) => {
      setPeriodTypeState(t);
      setPeriodValue(t === 'MONTH' ? seoulNow().getMonth() + 1 : t === 'QUARTER' ? Math.floor(seoulNow().getMonth() / 3) + 1 : 1);
      if (t === 'WEEK' || t === 'DAY') moveWeek(lastSunday()); // 주별·일별을 선택할 때마다 가장 최근의 지난 주일을 기본 선택
    },
    [moveWeek],
  );

  const periodValueOptions =
    selPeriodType === 'MONTH'
      ? Array.from({ length: 12 }, (_, i) => ({ value: i + 1, label: `${i + 1}월` }))
      : selPeriodType === 'QUARTER'
        ? [1, 2, 3, 4].map((q) => ({ value: q, label: `${q}분기` }))
        : [];

  return {
    // 보고서에 실제 적용된 값(계산·인쇄·PDF 기준)
    year,
    periodType,
    periodValue,
    // 선택 칸에 보이는 값과 변경 함수(적용은 잠시 뒤). pending이면 아직 이전 선택의 보고서가 보이는 중입니다.
    sel: { year: selYear, periodType: selPeriodType, periodValue: selPeriodValue, isWeek: selPeriodType === 'WEEK', isDay: selPeriodType === 'DAY', isRange: selPeriodType === 'WEEK' || selPeriodType === 'DAY' },
    pending: pending || monthSums.loading || sourceLoading,
    /** 기간의 내역이나 분기·연도 합계를 읽지 못함(보고서 숫자를 믿을 수 없음) */
    loadFailed: monthSums.failed || sourceFailed,
    setYear,
    yearOptions,
    setPeriodType,
    setPeriodValue,
    periodValueOptions,
    months,
    donations,
    /** 분기·연도: 달('YYYY-MM')별 헌금 종류 합계(다 구하기 전에는 null). 그 외 기간은 null이고 donations를 씁니다. */
    monthSums: monthSums.sums,
    listMonths,
    listRange: isRange ? week : null,
    basis,
    setBasis,
    // 성도명 × 헌금 종류 표로 보여 주는 보고서(주별·월별)의 집계 기간. 연·분기는 null
    personKind: (isDay ? 'DAY' : isWeek ? 'WEEK' : periodType === 'MONTH' ? 'MONTH' : null) as 'WEEK' | 'MONTH' | 'DAY' | null,
    personRange: isRange ? week : periodType === 'MONTH' ? monthRange : null,
    // 주별 전용
    isWeek,
    isDay,
    isRange,
    week,
    weekDate: weekText,
    setWeekDate,
    prevWeek: () => moveWeek(shiftWeek(latestWeek.current, -1)),
    nextWeek: () => moveWeek(shiftWeek(latestWeek.current, 1)),
    prevDay: () => moveWeek(shiftDay(latestWeek.current, -1)),
    nextDay: () => moveWeek(shiftDay(latestWeek.current, 1)),
    goLastSunday: () => moveWeek(lastSunday()),
    label: isDay ? `${withWeekday(week.start)} 일별` : isWeek ? `${withWeekday(week.start)} ~ ${withWeekday(week.end)} 주별` : periodLabel(year, periodType, periodValue),
  };
}

export type ReportFilters = ReturnType<typeof useReportFilters>;
