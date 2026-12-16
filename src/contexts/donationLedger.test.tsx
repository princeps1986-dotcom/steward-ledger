// @vitest-environment jsdom
// 헌금 동작을 무작위로 섞고, 단순한 '정답 장부'(Map)와 저장소·화면·합계를 매번 맞춰 봅니다.
// 헌금을 바꾸는 기능을 새로 만들면 step()에 그 동작을 더합니다. 더 오래 돌리려면 GAMES를 잠시 늘립니다(1,500판 약 5분).
import 'fake-indexeddb/auto';
import { act, renderHook } from '@testing-library/react';
import { File as NodeFile } from 'node:buffer';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { backupLines, resetAllData } from '../services/backup/backupService';
import { restoreFromFile, scanBackupFile, type ReadableBackup } from '../services/backup/streamRestore';
import { sha256Hex } from '../services/backup/validation';
import { bulkReceiptTargets } from '../services/domain/receipt';
import { buildWeeklyMatrix } from '../services/domain/weekly';
import { auditKey, KEYS } from '../services/storage/keys';
import { getItem, listDonationYears, monthsOfYear, readMonth, transact } from '../services/storage/storageService';
import { DonationProvider, useDonationSelector } from './DonationContext';
import type { AuditLog, Donation, DonationDraft, Member, OfferingType } from './types';

const GAMES = 25;
const STEPS = 40;
const YEARS = ['2024', '2025', '2026'];
const YMS = YEARS.flatMap((y) => ['01', '02', '12'].map((m) => `${y}-${m}`));
const TYPE_IDS = ['t1', 't2', 't3'];
const members: Member[] = ['m1', 'm2', 'm3'].map((id, i) => ({
  id, name: `성도${i}`, phoneLast4: `000${i}`, position: '', isFamilyHead: i === 0, familyGroupId: i < 2 ? 'm1' : undefined, isActive: true, createdAt: '2024-01-01T00:00:00Z', updatedAt: '',
}));
const types: OfferingType[] = TYPE_IDS.map((id, i) => ({ id, name: `종류${i}`, displayArea: 'PRIMARY', quickAmounts: [], sortOrder: i + 1, isActive: true }));
const memberById = new Map(members.map((m) => [m.id, m]));
const typeById = new Map(types.map((t) => [t.id, t]));

interface Row { date: string; memberId: string | null; typeId: string; amount: number }
type Ledger = Map<string, Row>;
/** 저장한 묶음에서 건마다: 새로 만들었으면 before 없음, 합산했으면 합산 전 금액 */
type SavedRow = { id: string; before?: number; after: Row };

const line = (id: string, r: Row) => `${id}|${r.date}|${r.memberId}|${r.typeId}|${r.amount}`;
const text = (rows: Iterable<[string, Row]>) => [...rows].map(([id, r]) => line(id, r)).sort();
const ofDonation = (d: Donation): [string, Row] => [d.id, { date: d.date, memberId: d.memberId, typeId: d.offeringTypeId, amount: d.amount }];
const sumOf = (rows: readonly { amount: number }[]) => rows.reduce((s, r) => s + r.amount, 0);
const yearOf = (date: string) => date.slice(0, 4);
const ymOf = (date: string) => date.slice(0, 7);

async function makeBackup(): Promise<ReadableBackup> {
  let body = '';
  for await (const l of backupLines()) body += l;
  return new NodeFile([`${body}${JSON.stringify({ t: 'end', sha256: await sha256Hex(body) })}\n`], 'b.json') as unknown as ReadableBackup;
}

async function play(game: number) {
  let seed = 1000 + game; // 판마다 늘 같은 순서(실패하면 그대로 다시 해 볼 수 있게)
  const rnd = (n: number) => Math.floor(((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * n);
  const pick = <T,>(a: readonly T[]): T => a[rnd(a.length)];
  const anyDate = () => `${pick(YMS)}-${pick(['01', '15', '28'])}`;
  const anyAmount = () => (1 + rnd(50)) * 1000;

  await resetAllData();
  await transact(async () => ({ writes: [{ key: KEYS.members, value: members }, { key: KEYS.offeringTypes, value: types }], result: 0 }));
  let ledger: Ledger = new Map();
  let audits: Record<string, number> = {};
  let history: SavedRow[][] = [];
  let backup: { file: ReadableBackup; ledger: Ledger; audits: Record<string, number> } | null = null;
  const logged = (date: string) => void (audits[yearOf(date)] = (audits[yearOf(date)] ?? 0) + 1);
  const done: string[] = [];

  // 메모리 한도를 작게 두어 달이 내려갔다 다시 올라오는 경우도 섞입니다.
  const wrapper = ({ children }: { children: ReactNode }) => <DonationProvider maxLoadedRows={6}>{children}</DonationProvider>;
  const { result, unmount } = renderHook(() => useDonationSelector((s) => s), { wrapper });
  const actions = () => result.current.actions;

  /** 동작을 달 읽기와 겹쳐 실행합니다. 거절되면 오류를 돌려줍니다. */
  const run = async <T,>(fn: () => Promise<T>): Promise<{ value?: T; error?: string }> => {
    const months = rnd(3) === 0 ? pick([[pick(YMS)], YMS.slice(0, 3), YMS]) : [];
    const out: { value?: T; error?: string } = {};
    await act(async () => {
      const load = actions().ensureMonths(months);
      try {
        out.value = await fn();
      } catch (e) {
        out.error = (e as Error).message;
      }
      await load;
    });
    return out;
  };
  const storedRow = async (id: string) => (await readMonth(ymOf(ledger.get(id)!.date))).find((d) => d.id === id)!;

  const save = async () => {
    const date = anyDate();
    const memberId = pick([null, 'm1', 'm2', 'm3']);
    const mode = rnd(4) ? 'MERGE' : 'SEPARATE';
    const typeIds = TYPE_IDS.filter(() => rnd(2));
    const drafts: DonationDraft[] = (typeIds.length ? typeIds : ['t1']).map((offeringTypeId) => ({
      date, memberId, donorDisplayName: memberId ? memberById.get(memberId)!.name : '무명1', familyGroupIdSnapshot: null, offeringTypeId, amount: anyAmount(),
    }));
    done.push(`저장 ${mode} ${date} ${memberId} ${drafts.map((d) => `${d.offeringTypeId}:${d.amount}`)}`);
    const { value: batch, error } = await run(() => actions().saveBatch(drafts, mode));
    expect(error).toBeUndefined();
    const created = [...batch!.createdIds];
    const merged = batch!.mergedBefore.map((d) => d.id);
    history.unshift(
      drafts.map((d): SavedRow => {
        const same = mode === 'MERGE' && memberId ? [...ledger].filter(([, r]) => r.date === date && r.memberId === memberId && r.typeId === d.offeringTypeId).map(([id]) => id) : [];
        const id = (same.length ? merged : created).shift()!;
        if (same.length) expect(same).toContain(id);
        const before = same.length ? ledger.get(id)!.amount : undefined;
        const after: Row = { date, memberId, typeId: d.offeringTypeId, amount: (before ?? 0) + d.amount };
        ledger.set(id, after);
        if (before !== undefined) logged(date);
        return { id, before, after };
      }),
    );
    expect([...created, ...merged]).toEqual([]);
    history = history.slice(0, 10);
  };

  const update = async (id: string) => {
    const old = ledger.get(id)!;
    const next: Row = { ...old, date: rnd(2) ? anyDate() : old.date, typeId: rnd(2) ? pick(TYPE_IDS) : old.typeId, amount: rnd(2) ? anyAmount() : old.amount };
    const clash = (next.date !== old.date || next.typeId !== old.typeId) && !!next.memberId && [...ledger].some(([i, r]) => i !== id && r.date === next.date && r.memberId === next.memberId && r.typeId === next.typeId);
    done.push(`수정 ${line(id, old)} → ${line(id, next)}`);
    const row = await storedRow(id);
    const { error } = await run(() => actions().updateDonation(row, { ...row, date: next.date, offeringTypeId: next.typeId, amount: next.amount }, '시험'));
    expect(!!error).toBe(clash); // 겹치면 거절, 아니면 저장
    if (error) return;
    ledger.set(id, next);
    logged(next.date);
  };

  const remove = async (id: string) => {
    done.push(`삭제 ${id}`);
    const row = await storedRow(id);
    expect((await run(() => actions().deleteDonation(row, '시험'))).error).toBeUndefined();
    ledger.delete(id);
    logged(row.date);
  };

  const undo = async () => {
    if (!history.length) return;
    const left = history[0].filter((s) => ledger.has(s.id));
    const changed = left.some((s) => line(s.id, ledger.get(s.id)!) !== line(s.id, s.after));
    done.push('복구하기');
    const { error } = await run(() => actions().undoLast());
    expect(!!error).toBe(changed); // 저장 뒤 수정했으면 거절
    if (error) return;
    for (const s of left) {
      if (s.before === undefined) ledger.delete(s.id);
      else ledger.set(s.id, { ...s.after, amount: s.before });
      logged(s.after.date);
    }
    history.shift();
  };

  const removePeriod = async () => {
    const [from, to] = [pick(YMS), pick(YMS)].sort();
    done.push(`기간 삭제 ${from}~${to}`);
    const gone = [...ledger].filter(([, r]) => ymOf(r.date) >= from && ymOf(r.date) <= to);
    expect(await run(() => actions().deletePeriod(from, to, '시험 삭제'))).toEqual({ value: gone.length });
    for (const [id] of gone) ledger.delete(id);
    for (const y of new Set(gone.map(([, r]) => yearOf(r.date)))) logged(y); // 해마다 요약 한 줄
  };

  const restore = async () => {
    if (!backup) return;
    const scan = await scanBackupFile(backup.file);
    if (!scan.ok) throw new Error('백업을 읽지 못함');
    const full = rnd(3) === 0;
    const years = Object.keys(scan.yearCounts).filter(() => full || rnd(2));
    if (!years.length && !full) return;
    done.push(`복원 ${full ? '전체' : years}`);
    await restoreFromFile(backup.file, scan, years, undefined, full);
    const picked = (date: string) => full || years.includes(yearOf(date));
    ledger = new Map([...[...ledger].filter(([, r]) => !picked(r.date)), ...[...backup.ledger].filter(([, r]) => picked(r.date))]);
    audits = Object.fromEntries(YEARS.map((y) => [y, (picked(y) ? backup!.audits : audits)[y] ?? 0]));
    history = [];
    await act(() => actions().reloadAll());
  };

  const step = async () => {
    const roll = rnd(20);
    const id = ledger.size ? pick([...ledger.keys()]) : null;
    if (!id || roll < 8) await save();
    else if (roll < 12) await update(id);
    else if (roll < 14) await remove(id);
    else if (roll < 17) await undo();
    else if (roll < 18) await removePeriod();
    else if (roll < 19) {
      done.push('백업');
      backup = { file: await makeBackup(), ledger: new Map(ledger), audits: { ...audits } };
    } else await restore();
  };

  const check = async () => {
    const stored: Donation[] = [];
    for (const ym of YEARS.flatMap(monthsOfYear)) stored.push(...(await readMonth(ym)));
    expect(text(stored.map(ofDonation))).toEqual(text(ledger));
    for (const [ym, list] of Object.entries(result.current.months)) expect(text(list.map(ofDonation))).toEqual(text([...ledger].filter(([, r]) => ymOf(r.date) === ym)));
    const years = [...new Set([...ledger.values()].map((r) => yearOf(r.date)))].sort();
    expect([...(await listDonationYears())].sort()).toEqual(years);
    expect([...result.current.years].sort()).toEqual(years);
    for (const y of YEARS) {
      expect((await getItem<AuditLog[]>(auditKey(y)))?.length ?? 0).toBe(audits[y] ?? 0);
      const rows = [...ledger.values()].filter((r) => yearOf(r.date) === y);
      const report = buildWeeklyMatrix(stored, types, { start: `${y}-01-01`, end: `${y}-12-31` });
      expect([report.total, report.count, report.rows.reduce((s, r) => s + r.total, 0)]).toEqual([sumOf(rows), rows.length, sumOf(rows)]);
      for (const mode of ['PERSON', 'FAMILY'] as const) {
        const receipts = bulkReceiptTargets(stored.filter((d) => yearOf(d.date) === y), members, memberById, typeById, mode);
        expect(sumOf(receipts.flatMap((t) => t.byType))).toBe(sumOf(rows.filter((r) => r.memberId)));
      }
    }
  };

  for (let s = 0; s < STEPS; s++) {
    try {
      await step();
      await act(async () => {});
      await check();
    } catch (e) {
      throw new Error(`${game}판 ${s}번째에서 정답 장부와 다름\n최근 동작:\n${done.slice(-5).join('\n')}\n${(e as Error).message}`, { cause: e });
    }
  }
  unmount();
}

describe('저장·합산·수정·삭제·복구하기·기간 삭제·백업 복원을 무작위로 섞어도', () => {
  it('저장소·화면·연도 목록·이력 건수·보고서·영수증 합계가 정답 장부와 같다', async () => {
    for (let game = 0; game < GAMES; game++) await play(game);
  }, 120_000);
});
