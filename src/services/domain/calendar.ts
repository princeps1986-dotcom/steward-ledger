/** 요일 머리글 (일요일 시작) */
export const WEEKDAY_LABELS = ['일', '월', '화', '수', '목', '금', '토'] as const;

interface CalendarCell {
  /** YYYY-MM-DD */
  date: string;
  day: number;
  /** 표시 중인 달에 속하는지 */
  inMonth: boolean;
  isSunday: boolean;
}

const pad = (n: number, w = 2): string => String(n).padStart(w, '0');
/** PC 시간대의 날짜 Date → 'YYYY-MM-DD'. 잘못된 날짜면 오류(RangeError)를 던집니다. */
export function fmtYmd(d: Date): string {
  if (Number.isNaN(d.getTime())) throw new RangeError('Invalid time value');
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
const fmt = fmtYmd;

/** 'YYYY-MM-DD' → 그날 0시(PC 시간대). 형식이 틀리거나 없는 날짜(2월 30일 등)면 null. 두 자리 연도도 1900년대로 바뀌지 않게 setFullYear를 씁니다. */
export function parseYmd(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const [y, mo, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const d = new Date(2000, 0, 1);
  d.setFullYear(y, mo - 1, day);
  return d.getFullYear() === y && d.getMonth() === mo - 1 && d.getDate() === day ? d : null;
}

/** 날짜에 n일을 더한 새 Date */
export function addDays(d: Date, n: number): Date {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
}
/** 그 주의 일요일 */
const startOfWeek = (d: Date): Date => addDays(d, -d.getDay());
/** 유효한 'YYYY-MM-DD'만 받는 곳에서 씁니다(아니면 오류) */
const mustParse = (s: string): Date => parseYmd(s) ?? new Date(NaN);

/** 달력 그리드: 일요일 시작, 항상 6주(42칸)로 높이를 고정합니다. month는 1~12. */
export function buildMonthGrid(year: number, month: number): CalendarCell[][] {
  const first = new Date(year, month - 1, 1);
  const start = startOfWeek(first);
  const weeks: CalendarCell[][] = [];
  for (let w = 0; w < 6; w++) {
    const row: CalendarCell[] = [];
    for (let i = 0; i < 7; i++) {
      const d = addDays(start, w * 7 + i);
      row.push({ date: fmt(d), day: d.getDate(), inMonth: d.getMonth() === month - 1, isSunday: i === 0 });
    }
    weeks.push(row);
  }
  return weeks;
}

/** 월 이동 (delta개월). month는 1~12. */
export function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const idx = year * 12 + (month - 1) + delta;
  return { year: Math.floor(idx / 12), month: (((idx % 12) + 12) % 12) + 1 };
}

export interface WeekRange {
  /** 해당 주의 일요일 */
  start: string;
  /** 해당 주의 토요일 */
  end: string;
}

/** 주 범위(일요일~토요일). date는 유효한 YYYY-MM-DD여야 합니다. */
export function weekRangeOf(date: string): WeekRange {
  const start = startOfWeek(mustParse(date));
  return { start: fmt(start), end: fmt(addDays(start, 6)) };
}

/** 월별 보고서의 집계 기간: 그 달 1일 ~ 말일 (WeekRange와 같은 모양) */
export function monthRangeOf(year: string, month: number): WeekRange {
  const first = mustParse(`${year}-${pad(month)}-01`);
  return { start: fmt(first), end: fmt(new Date(first.getFullYear(), first.getMonth() + 1, 0)) };
}

/** 날짜(YYYY-MM-DD)의 요일 글자(일~토). 유효하지 않으면 null. */
export function weekdayLabelOf(date: string): { label: string; isSunday: boolean } | null {
  const d = parseYmd(date);
  if (!d) return null;
  return { label: WEEKDAY_LABELS[d.getDay()], isSunday: d.getDay() === 0 };
}

/** n일 앞/뒤 날짜 */
export function shiftDay(date: string, n: number): string {
  return fmt(addDays(mustParse(date), n));
}

/** n주 앞/뒤 날짜 */
export function shiftWeek(date: string, n: number): string {
  return fmt(addDays(mustParse(date), n * 7));
}
