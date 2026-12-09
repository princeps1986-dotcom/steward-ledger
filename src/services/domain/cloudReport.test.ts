import { describe, expect, it } from 'vitest';
import type { Donation, OfferingType } from '../../contexts/types';
import { reportDigest, reportKey, reportPayload } from './cloudReport';
import { buildWeeklyMatrix } from './weekly';

const type = (id: string, name: string, sortOrder: number, isActive = true): OfferingType => ({ id, name, displayArea: 'PRIMARY', quickAmounts: [], sortOrder, isActive });
const types = [type('t1', '주정헌금', 1), type('t2', '십일조', 2), type('t3', '감사헌금', 3, false)];
const d = (id: string, date: string, memberId: string | null, name: string, offeringTypeId: string, amount: number): Donation => ({
  id, date, memberId, donorDisplayName: name, offeringTypeId, amount, createdAt: '2026-12-06T00:00:00Z',
});
const list = [
  d('a', '2026-12-06', 'm1', '홍길동', 't1', 10000),
  d('b', '2026-12-06', 'm1', '홍길동', 't2', 300000),
  d('c', '2026-12-07', 'm2', '김철수', 't3', 50000), // 비활성 종류도 쓰였으면 열이 생김
  d('e', '2026-12-06', null, '무명#1', 't1', 3000),
];
const week = { start: '2026-12-06', end: '2026-12-12' };

describe('클라우드 보고서 JSON(cloudReport)', () => {
  it('동명이인은 PC 앱처럼 구분 표기를 이름에 붙이고, 무명 줄에는 붙이지 않는다', () => {
    const r = reportPayload('weekly', buildWeeklyMatrix(list, types, week), week, '1.6.0', undefined, (id) => (id === 'm1' ? '1234' : null));
    expect(r.rows.map((x) => x.name)).toEqual(['김철수', '홍길동(1234)', '무명#1 (일)']);
  });

  it('화면 표와 같은 행·열·합계·인원을 담는다', () => {
    const m = buildWeeklyMatrix(list, types, week);
    const r = reportPayload('weekly', m, week, '1.6.0', '2026-12-14T00:00:00Z');
    expect(r.columns.map((c) => c.name)).toEqual(['주정헌금', '십일조', '감사헌금']);
    expect(r.rows.map((x) => x.name)).toEqual(['김철수', '홍길동', '무명#1 (일)']);
    expect(r.rows[1]).toEqual({ name: '홍길동', isAnonymous: false, cells: [10000, 300000, 0], total: 310000 });
    expect(r.rows[2].isAnonymous).toBe(true);
    expect(r.columnTotals).toEqual([13000, 300000, 50000]);
    expect([r.total, r.count, r.people]).toEqual([363000, 4, 3]);
    expect(r.period).toEqual({ start: '2026-12-06', end: '2026-12-12', label: '2026-12-06 (일) ~ 2026-12-12 (토)' });
    expect(r).toMatchObject({ schema: 1, kind: 'weekly', createdAt: '2026-12-14T00:00:00Z', appVersion: '1.6.0' });
  });

  it('월별도 성도 행이 있고 이름표는 YYYY-MM', () => {
    const month = { start: '2026-12-01', end: '2026-12-31' };
    const r = reportPayload('monthly', buildWeeklyMatrix(list, types, month), month, '1.6.0');
    expect(r.rows.length).toBe(3);
    expect(r.period.label).toBe('2026-12');
  });

  it('저장 이름은 정해진 형식', () => {
    expect(reportKey({ kind: 'weekly', period: { ...week, label: '' } })).toBe('weekly/2026-12-06_2026-12-12.json');
    expect(reportKey({ kind: 'monthly', period: { start: '2026-12-01', end: '2026-12-31', label: '' } })).toBe('monthly/2026-12.json');
  });

  it('지문은 만든 시각만 다르면 같고, 헌금 한 건만 바뀌어도 다르다', async () => {
    const m = buildWeeklyMatrix(list, types, week);
    const a = await reportDigest(reportPayload('weekly', m, week, '1.6.0', '2026-12-14T00:00:00Z'));
    const b = await reportDigest(reportPayload('weekly', m, week, '1.6.1', '2026-12-15T00:00:00Z'));
    const changed = buildWeeklyMatrix([...list.slice(1), { ...list[0], amount: 20000 }], types, week);
    const c = await reportDigest(reportPayload('weekly', changed, week, '1.6.0', '2026-12-14T00:00:00Z'));
    expect(a).toBe(b);
    expect(c).not.toBe(a);
  });
});
