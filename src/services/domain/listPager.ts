import type { Donation } from '../../contexts/types';
import { filterByDonor, sortForList } from './donationList';

interface ListCriteria {
  query: string;
  /** 주별처럼 달의 일부만 볼 때의 날짜 범위(양 끝 포함). 없으면 달 전체 */
  range: { start: string; end: string } | null;
}

/** 한 달의 조건에 맞는 내역 요약. rows는 최신순이며, 메모리 예산을 넘으면 건수·합계만 남기고 null */
interface ListSlice {
  version: string;
  count: number;
  total: number;
  rows: Donation[] | null;
}

const critKeyOf = (c: ListCriteria): string => `${c.query}|${c.range?.start ?? ''}|${c.range?.end ?? ''}`;

function select(list: readonly Donation[], c: ListCriteria): Donation[] {
  const inRange = c.range ? list.filter((d) => d.date >= c.range!.start && d.date <= c.range!.end) : list;
  return sortForList(filterByDonor(inRange, c.query));
}

/**
 * "전체 입력 내역"을 달 단위로 나누어 읽는 도구(화면과 무관한 순수 로직). 기간의 모든 내역을 메모리에 올리지 않고,
 * 달마다 건수·합계만 구해 두었다가 화면에 보이는 행이 속한 달만 읽습니다. 합쳐서 keepBudget건까지는 행을 그대로 들고 있어
 * (작은 기간은 한 번만 읽음) 그보다 큰 기간만 달을 다시 읽습니다. 달이 바뀌었는지는 version(문자열)으로 알아내 바뀐 달만 다시 읽습니다.
 */
export class ListPager {
  private slices = new Map<string, ListSlice>();
  /** 예산 때문에 행을 버린 달을 보여 줄 때 읽어 둔 임시 행(최근 3개 달) */
  private demand = new Map<string, { version: string; rows: Donation[] }>();
  private pending = new Set<string>();
  private crit: ListCriteria = { query: '', range: null };
  private critKey = critKeyOf(this.crit);

  constructor(
    private readonly read: (ym: string) => Promise<Donation[]>,
    private readonly keepBudget = 50_000,
    private readonly onChange: () => void = () => undefined,
    /** 화면에 보일 달을 읽지 못했을 때(건수는 합계에서 알지만 행을 못 읽음) */
    private readonly onFail: () => void = () => undefined,
  ) {}

  /**
   * months(최신 달부터)의 요약을 최신 상태로 맞춥니다. 달 하나를 읽을 때마다 onChange를 부릅니다. cancelled가 true가 되면 멈춥니다.
   * known이 그 달의 건수·합계를 알려 주면(조건 없이 달 전체를 볼 때의 달별 합계) 그 달은 읽지 않고, 행은 화면에 보일 때 읽습니다.
   */
  async refresh(
    months: readonly string[],
    versionOf: (ym: string) => string,
    crit: ListCriteria,
    cancelled: () => boolean,
    known?: (ym: string) => { count: number; total: number } | undefined,
  ): Promise<void> {
    const key = critKeyOf(crit);
    if (key !== this.critKey) {
      this.critKey = key;
      this.slices.clear();
      this.demand.clear();
    }
    this.crit = crit;
    for (const ym of [...this.slices.keys()]) if (!months.includes(ym)) this.slices.delete(ym);
    let seeded = false;
    for (const ym of months) {
      const version = versionOf(ym);
      const k = known?.(ym);
      const cur = this.slices.get(ym);
      if (k) {
        // 합계가 늦게 갱신되어 건수가 달라졌으면 새 건수로 바꿉니다(이미 읽어 둔 행은 같은 건수일 때만 유지).
        if (cur?.version !== version || cur.count !== k.count) {
          this.slices.set(ym, { version, count: k.count, total: k.total, rows: null });
          seeded = true;
        }
        continue;
      }
      if (cur?.version === version) continue;
      const rows = select(await this.read(ym), crit);
      if (cancelled()) return;
      let kept = 0;
      for (const [m, s] of this.slices) if (m !== ym) kept += s.rows?.length ?? 0;
      let total = 0;
      for (const d of rows) total += d.amount;
      this.slices.set(ym, { version, count: rows.length, total, rows: kept + rows.length <= this.keepBudget ? rows : null });
      this.onChange();
    }
    if (seeded && !cancelled()) this.onChange();
  }

  get count(): number {
    let n = 0;
    for (const s of this.slices.values()) n += s.count;
    return n;
  }

  get total(): number {
    let n = 0;
    for (const s of this.slices.values()) n += s.total;
    return n;
  }

  /** i번째(최신순) 내역. 그 달의 행을 아직 읽는 중이면 null을 돌려주고, 다 읽으면 onChange를 부릅니다. */
  rowAt(months: readonly string[], i: number): Donation | null {
    for (const ym of months) {
      const s = this.slices.get(ym);
      if (!s) continue;
      if (i >= s.count) {
        i -= s.count;
        continue;
      }
      const rows = s.rows ?? (this.demand.get(ym)?.version === s.version ? this.demand.get(ym)!.rows : null);
      if (rows) return rows[i] ?? null;
      this.load(ym, s.version);
      return null;
    }
    return null;
  }

  private load(ym: string, version: string): void {
    if (this.pending.has(ym)) return;
    this.pending.add(ym);
    const crit = this.crit;
    void this.read(ym)
      .then((list) => {
        this.pending.delete(ym);
        // 읽는 사이 달이나 조건이 바뀌었으면 버리고, 다시 그려 새로 읽게 합니다(알리지 않으면 줄이 빈 채로 남음).
        if (this.critKey !== critKeyOf(crit) || this.slices.get(ym)?.version !== version) return this.onChange();
        this.demand.delete(ym);
        this.demand.set(ym, { version, rows: select(list, crit) });
        while (this.demand.size > 3) this.demand.delete(this.demand.keys().next().value as string);
        this.onChange();
      })
      .catch(() => {
        this.pending.delete(ym);
        this.onFail(); // 읽기 실패를 알립니다. 다시 읽지는 않고 다음에 그릴 때 한 번 더 시도합니다(무한 반복 방지).
      });
  }
}
