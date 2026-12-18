import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuditLog, Donation } from '../../contexts/types';
import { resetStorage } from '../storage/testLedger';
import { countYearDonations, getItem, listDonationMonths, monthWrite, readMonth, transact } from '../storage/storageService';
import { auditKey, KEYS } from '../storage/keys';
import { backupLines } from './backupService';
import { decryptedBackup, interruptedRestore, isNdjsonFile, MAX_LINE_CHARS, readFileLines, restoreFromFile, scanBackupFile, yearRowsOf } from './streamRestore';
import { sha256Hex } from './validation';

const d = (id: string, date: string): Donation =>
  ({ id, date, memberId: null, donorDisplayName: '무명1', offeringTypeId: 't', amount: 1000, createdAt: `c${id}`, updatedAt: 'x' }) as Donation;
const NL = String.fromCharCode(10);

async function makeBackup(name = 'b.json'): Promise<File> {
  let body = '';
  for await (const l of backupLines()) body += l;
  return new File([body + JSON.stringify({ t: 'end', sha256: await sha256Hex(body) }) + NL], name);
}
const gzip = async (f: File): Promise<File> => new File([await new Response(f.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()], `${f.name}.gz`);

beforeEach(async () => {
  resetStorage();
  await transact(async () => ({ writes: [monthWrite('2025-03', [d('a', '2025-03-02')]), monthWrite('2026-01', [d('b', '2026-01-04'), d('c', '2026-01-11')])], result: 0 }));
});

describe('readFileLines', () => {
  it('rebuilds lines split across tiny chunks, including multi-byte characters', async () => {
    const lines = ['{"a":"헌금"}' + NL, NL, '{"b":"무명1 가나다라마바사"}' + NL, 'tail-no-newline'];
    const bytes = new TextEncoder().encode(lines.join(''));
    const tiny = {
      stream: () =>
        new ReadableStream<Uint8Array>({
          start(c) {
            for (let i = 0; i < bytes.length; i += 3) c.enqueue(bytes.slice(i, i + 3));
            c.close();
          },
        }),
    };
    const out: string[] = [];
    for await (const l of readFileLines(tiny)) out.push(l);
    expect(out).toEqual(lines);
  });
});

describe('scanBackupFile', () => {
  it('verifies plain and gz files and counts donations per year', async () => {
    const f = await makeBackup();
    expect(await isNdjsonFile(f)).toBe(true);
    expect(await isNdjsonFile(await gzip(f))).toBe(true);
    // 예전 형식(한 덩어리 JSON)과 프리픽스보다 짧은 파일은 줄 단위가 아님
    expect(await isNdjsonFile(new File([JSON.stringify({ schemaVersion: 2, payload: {} })], 'old.json'))).toBe(false);
    expect(await isNdjsonFile(new File(['{"nd'], 'short.json'))).toBe(false);
    for (const file of [f, await gzip(f)]) {
      const r = await scanBackupFile(file);
      expect(r.ok && r.yearCounts).toEqual({ '2025': 1, '2026': 2 });
    }
  });

  it('rejects tampered and truncated files', async () => {
    const text = await (await makeBackup()).text();
    const tampered = await scanBackupFile(new File([text.replace('"amount":1000', '"amount":9999')], 'x.json'));
    expect(tampered).toMatchObject({ ok: false });
    expect(!tampered.ok && tampered.error).toContain('무결성');
    const cut = await scanBackupFile(new File([text.slice(0, text.lastIndexOf(NL + '{"t":"end"'))], 'x.json'));
    expect(cut).toMatchObject({ ok: false });
  });
});

describe('restoreFromFile', () => {
  it('replaces only the chosen year from the file, keeps other years, and clears the in-progress marker', async () => {
    const file = await gzip(await makeBackup());
    // 백업 뒤에 현재 데이터가 바뀜: 2026에 다른 내역, 2025에 추가 내역
    await transact(async () => ({ writes: [monthWrite('2026-01', [d('z', '2026-01-25')]), monthWrite('2025-03', [d('a', '2025-03-02'), d('y', '2025-03-09')])], result: 0 }));
    const scan = await scanBackupFile(file);
    if (!scan.ok) throw new Error(scan.error);
    await restoreFromFile(file, scan, ['2026']);
    expect((await readMonth('2026-01')).map((x) => x.id).sort()).toEqual(['b', 'c']);
    expect((await readMonth('2025-03')).map((x) => x.id).sort()).toEqual(['a', 'y']); // 다른 연도는 그대로
    expect(await interruptedRestore()).toBeNull();
    expect(await listDonationMonths()).toEqual(['2025-03', '2026-01']);
  });

  it('full restore wipes the current data (including years not in the backup) and replaces it with the backup', async () => {
    const file = await makeBackup();
    // 백업 뒤에 현재 데이터가 바뀜: 2026 내역 교체, 백업에 없는 2027 추가
    await transact(async () => ({ writes: [monthWrite('2026-01', [d('z', '2026-01-25')]), monthWrite('2027-05', [d('w', '2027-05-01')])], result: 0 }));
    const scan = await scanBackupFile(file);
    if (!scan.ok) throw new Error(scan.error);
    await restoreFromFile(file, scan, Object.keys(scan.yearCounts), undefined, true);
    expect((await readMonth('2026-01')).map((x) => x.id).sort()).toEqual(['b', 'c']);
    expect((await readMonth('2025-03')).map((x) => x.id)).toEqual(['a']);
    expect(await listDonationMonths()).toEqual(['2025-03', '2026-01']); // 2027은 삭제
    expect(await interruptedRestore()).toBeNull();
  });

  it('full restore keeps the audit logs of a year that has no donations (복원 창의 연도 목록 그대로)', async () => {
    const log: AuditLog = { id: 'l1', targetId: 'x', action: 'DELETE', beforeSnapshot: d('x', '2024-06-02'), afterSnapshot: null, reason: '중복 입력 삭제', timestamp: '2024-06-02T09:00:00.000Z' };
    await transact(async () => ({ writes: [{ key: auditKey('2024'), value: [log] }], result: 0 }), { ignoreYearLocks: true });
    const file = await makeBackup();
    await transact(async () => ({ writes: [{ key: auditKey('2024'), value: null }], result: 0 }), { ignoreYearLocks: true });
    const scan = await scanBackupFile(file);
    if (!scan.ok) throw new Error(scan.error);
    const rows = yearRowsOf(scan);
    expect(rows).toContainEqual({ year: '2024', count: 0 });
    await restoreFromFile(file, scan, rows.map((r) => r.year), undefined, true);
    expect(await getItem<AuditLog[]>(auditKey('2024'))).toEqual([log]);
  });

  it('기간 삭제 요약 이력은 백업·복원 뒤에도 그대로 남고, 형식이 틀린 요약은 거절한다', async () => {
    const sum: AuditLog = { id: 'p1', action: 'PERIOD_DELETE', from: '2024-01', to: '2024-03', count: 2, amount: 3000, byType: [{ offeringTypeId: 't1', count: 2, amount: 3000 }], reason: '잘못 가져온 자료 정리', timestamp: '2024-04-01T09:00:00.000Z' };
    await transact(async () => ({ writes: [{ key: auditKey('2024'), value: [sum] }], result: 0 }), { ignoreYearLocks: true });
    const file = await makeBackup();
    await transact(async () => ({ writes: [{ key: auditKey('2024'), value: null }], result: 0 }), { ignoreYearLocks: true });
    const scan = await scanBackupFile(file);
    if (!scan.ok) throw new Error(scan.error);
    await restoreFromFile(file, scan, yearRowsOf(scan).map((r) => r.year), undefined, true);
    expect(await getItem<AuditLog[]>(auditKey('2024'))).toEqual([sum]);
    // 해를 넘는 범위는 형식 오류(요약은 해마다 따로 남김)
    const text = await file.text();
    const bad = new File([text.replace('"to":"2024-03"', '"to":"2025-01"')], 'bad.json');
    expect(await scanBackupFile(bad)).toMatchObject({ ok: false });
  });

  it('does not parse months of years that were not chosen, and reports added members/types', async () => {
    const file = await makeBackup();
    const scan = await scanBackupFile(file);
    if (!scan.ok) throw new Error(scan.error);
    expect(await countYearDonations('2025')).toBe(1);
    const parse = vi.spyOn(JSON, 'parse');
    try {
      const r = await restoreFromFile(file, scan, ['2026']);
      expect(r).toEqual({ addedMembers: 0, addedTypes: 0, updatedMembers: 0, updatedTypes: 0 });
      const parsed = parse.mock.calls.map(([t]) => String(t));
      expect(parsed.some((t) => t.startsWith('{"t":"donations","ym":"2026'))).toBe(true);
      expect(parsed.some((t) => t.startsWith('{"t":"donations","ym":"2025'))).toBe(false);
    } finally {
      parse.mockRestore();
    }
  });

  it('leaves the marker when the restore stops halfway', async () => {
    const file = await makeBackup();
    const scan = await scanBackupFile(file);
    if (!scan.ok) throw new Error(scan.error);
    // 시작 트랜잭션('복원 중' 표시)은 커밋되고, 본문을 쓰려고 파일을 읽다가 멈춥니다.
    const flaky = { stream: () => new ReadableStream({ start: (c) => c.error(new Error('읽기 실패')) }) };
    await expect(restoreFromFile(flaky as unknown as Blob, scan, ['2026'])).rejects.toThrow('읽기 실패');
    expect(await interruptedRestore()).toMatchObject({ years: ['2026'] });
  });

  it('removes a donation that was moved to another year after the backup, so it is not counted twice', async () => {
    const file = await makeBackup();
    // 백업 뒤 b의 날짜를 2025년으로 옮김
    await transact(async () => ({ writes: [monthWrite('2026-01', [d('c', '2026-01-11')]), monthWrite('2025-03', [d('a', '2025-03-02'), d('b', '2025-03-30')])], result: 0 }));
    const scan = await scanBackupFile(file);
    if (!scan.ok) throw new Error(scan.error);
    await restoreFromFile(file, scan, ['2026']);
    expect((await readMonth('2026-01')).map((x) => x.id).sort()).toEqual(['b', 'c']);
    expect((await readMonth('2025-03')).map((x) => x.id)).toEqual(['a']);
  });

  it('does not delete the same donation from a locked year', async () => {
    const file = await makeBackup();
    await transact(async () => ({ writes: [monthWrite('2026-01', [d('c', '2026-01-11')]), monthWrite('2025-03', [d('a', '2025-03-02'), d('b', '2025-03-30')])], result: 0 }));
    await transact(async () => ({ writes: [{ key: KEYS.settings, value: { lockedYears: ['2025'] } }], result: 0 }));
    const scan = await scanBackupFile(file);
    if (!scan.ok) throw new Error(scan.error);
    await restoreFromFile(file, scan, ['2026']);
    expect((await readMonth('2025-03')).map((x) => x.id).sort()).toEqual(['a', 'b']); // 잠근 해는 그대로
  });

  it('전체 복원이 끊긴 뒤 한 해만 복원하면 나머지 해가 표시에 남고, 모두 복원해야 지워진다', async () => {
    const file = await makeBackup();
    const scan = await scanBackupFile(file);
    if (!scan.ok) throw new Error(scan.error);
    const cut = new File([(await file.text()).split(NL).slice(0, 3).join(NL) + NL], 'x.json');
    await expect(restoreFromFile(cut, scan, ['2025', '2026'], {}, true)).rejects.toThrow();
    expect((await interruptedRestore())?.years).toEqual(['2025', '2026']);
    await expect(restoreFromFile(cut, scan, ['2026'])).rejects.toThrow(); // 한 해 복원이 또 끊겨도 앞의 해를 잊지 않음
    expect((await interruptedRestore())?.years).toEqual(['2025', '2026']);
    await restoreFromFile(file, scan, ['2026']);
    expect((await interruptedRestore())?.years).toEqual(['2025']);
    await restoreFromFile(file, scan, ['2025']);
    expect(await interruptedRestore()).toBeNull();
    expect(await listDonationMonths()).toEqual(['2025-03', '2026-01']);
  });

  it('stops with the marker left when the file changed after it was checked', async () => {
    const file = await makeBackup();
    const scan = await scanBackupFile(file);
    if (!scan.ok) throw new Error(scan.error);
    const text = await file.text();
    // 다른 내용이지만 형식은 맞는 파일(체크섬도 그 파일에 맞게 다시 계산)
    const body = text.slice(0, text.lastIndexOf('{"t":"end"')).replace('"amount":1000', '"amount":2000');
    const swapped = new File([body + JSON.stringify({ t: 'end', sha256: await sha256Hex(body) }) + NL], 'b.json');
    await expect(restoreFromFile(swapped, scan, ['2026'])).rejects.toThrow('체크섬이 다름');
    expect(await interruptedRestore()).toMatchObject({ years: ['2026'] });
    // 복원하는 해의 줄이 형식에 맞지 않으면 체크섬까지 가기 전에 멈춤(첫 금액은 2025년 줄)
    const broken = new File([text.replace('"amount":1000', '"amount":-5')], 'c.json');
    await expect(restoreFromFile(broken, scan, ['2025', '2026'])).rejects.toThrow('형식이 올바르지 않습니다');
  });
});

describe('한 줄 길이 제한', () => {
  it('줄바꿈 없는 거대한 줄은 끝까지 모으지 않고 멈춘다', async () => {
    const piece = new TextEncoder().encode('a'.repeat(1024 * 1024));
    let sent = 0;
    const huge = {
      stream: () =>
        new ReadableStream<Uint8Array>({
          pull(c) {
            if (sent++ > MAX_LINE_CHARS / piece.length + 1) c.close();
            else c.enqueue(piece);
          },
        }),
    };
    await expect((async () => { for await (const _ of readFileLines(huge)) void _; })()).rejects.toThrow('너무 깁니다');
  });
});

describe('decryptedBackup (암호화한 백업을 main이 풀어 주는 래퍼)', () => {
  it('읽을 때마다 새로 열어 조각을 줄로 이어 주고, 중간에 멈추면 닫는다', async () => {
    const enc = new TextEncoder();
    const log: string[] = [];
    let next = 0;
    const api = {
      openBackupReader: async (_f: File, pw?: string) => (log.push(`open:${pw}`), ++next),
      readBackup: async (id: number) => {
        const left = (reads[id] ??= id === 1 ? ['{"a":', '1}\n{"b":2}\n'] : Array.from({ length: 50 }, (_, i) => `{"n":${i}}\n`));
        return left.length ? enc.encode(left.shift()!) : null;
      },
      closeBackupReader: async (id: number) => (log.push(`close:${id}`), true),
    };
    const reads: Record<number, string[]> = {};
    const src = decryptedBackup(api, new File([], 'x.slbk'), '암호');
    const lines: string[] = [];
    for await (const l of readFileLines(src)) lines.push(l);
    expect(lines).toEqual(['{"a":1}\n', '{"b":2}\n']);
    for await (const l of readFileLines(src)) {
      void l;
      break; // 첫 줄만 읽고 멈춤 → 닫기
    }
    await new Promise((r) => setTimeout(r, 0)); // 취소가 파이프를 거쳐 원본까지 전달될 때까지
    expect(log).toEqual(['open:암호', 'open:암호', 'close:2']);
  });
});
