// 대용량 성능 측정: `npm run perf`. 일반 시험(`npm test`)에는 들어가지 않습니다.
// 규모: PERF_PER_WEEK(주일마다 건수, 기본 1000) × PERF_WEEKS(주 수, 기본 104) — 200만 건은 PERF_PER_WEEK=3850 PERF_WEEKS=520.
// PC앱과 같은 설정(파일 전체 암호화 SQLite, WAL, synchronous=FULL)의 임시 파일에 storageService 길로 씁니다.
// 앱에서는 화면↔main IPC가 더해지므로(1건 약 0.2ms, 1.6만 건 약 43ms) 이 PC에서 앞뒤 결과를 비교하는 용도로 씁니다.
import Database from 'better-sqlite3-multiple-ciphers';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { Donation } from '../../src/contexts/types';
import { backupLines } from '../../src/services/backup/backupService';
import { Sha256 } from '../../src/services/backup/sha256';
import { restoreFromFile, scanBackupFile } from '../../src/services/backup/streamRestore';
import { filterByDonor, sortForList } from '../../src/services/domain/donationList';
import { sumMonth } from '../../src/services/domain/periodSummary';
import { betterSqliteDb, createLedgerStore } from '../../src/services/storage/ledgerStore';
import { localBackend, setLedgerBackend } from '../../src/services/storage/storageService';
import { countDonationsBetween, findDuplicateRow, listDonationMonths, readMonth, rowWrite, transact } from '../../src/services/storage/storageService';
import { seed } from './seed';

const perWeek = Number(process.env.PERF_PER_WEEK ?? 1000);
const weeks = Number(process.env.PERF_WEEKS ?? 104);
const rows: [string, string][] = [];
const time = async <T>(name: string, fn: () => Promise<T> | T): Promise<T> => {
  const t0 = performance.now();
  const out = await fn();
  rows.push([name, `${Math.round(performance.now() - t0).toLocaleString('ko-KR')} ms`]);
  return out;
};

it('대용량 성능 측정', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'steward-perf-'));
  const file = join(dir, 'ledger.db');
  const conn = new Database(file);
  conn.pragma("cipher='sqlcipher'");
  conn.key(randomBytes(32));
  conn.pragma('journal_mode = WAL');
  conn.pragma('synchronous = FULL');
  setLedgerBackend(localBackend(createLedgerStore(betterSqliteDb(conn))));
  const made = await time(`데이터 만들기(성도 1,500명, ${perWeek}건 × ${weeks}주)`, () => seed({ perWeek, weeks }));
  const months = await time('헌금이 있는 달 목록', () => listDonationMonths());
  const last = months.at(-1)!;
  const year = last.slice(0, 4);
  const yearMonths = months.filter((m) => m.startsWith(year));
  const month = await time(`한 달 읽기(${last})`, () => readMonth(last));
  const yearRows = await time(`한 해 읽기(${year}, ${yearMonths.length}달)`, async () => (await Promise.all(yearMonths.map(readMonth))).flat());
  await time('한 해 종류별 합계', () => yearMonths.map((m) => sumMonth(yearRows.filter((d) => d.date.startsWith(m)))));
  await time('한 해 정렬(전체 입력 내역)', () => sortForList(yearRows));
  await time('한 해 이름 검색', () => filterByDonor(yearRows, '김민수'));
  await time('전체 건수 세기(색인)', () => countDonationsBetween(months[0], last));
  const d: Donation = { ...month[0], id: 'perf-new', createdAt: new Date().toISOString() };
  await time('같은 날짜·성도·종류 찾기', () => findDuplicateRow(d));
  await time('헌금 1건 저장', () => transact(async () => ({ writes: [rowWrite(last, { puts: [d], deletes: [] })], result: 0 })));

  const parts: string[] = [];
  await time('전체 백업 만들기(줄 단위·체크섬, 압축·파일 쓰기 제외)', async () => {
    const hash = new Sha256();
    const enc = new TextEncoder();
    for await (const line of backupLines()) {
      parts.push(line);
      hash.update(enc.encode(line));
    }
    parts.push(`${JSON.stringify({ t: 'end', sha256: hash.digestHex() })}\n`); // 앱은 main이 같은 끝 줄을 붙입니다.
  });
  const backup = new File(parts, 'perf.json');
  rows.push(['백업 크기(압축 전)', `${(backup.size / 1024 / 1024).toFixed(1)} MB`]);
  const scan = await time('백업 검사(체크섬·형식)', () => scanBackupFile(backup));
  if (!scan.ok) throw new Error(scan.error);
  await time('전체 복원', () => restoreFromFile(backup, scan, Object.keys(scan.yearCounts), undefined, true));
  expect(await countDonationsBetween(months[0], last)).toBe(made.donations + 1);
  conn.pragma('wal_checkpoint(TRUNCATE)');
  rows.push(['저장소 파일 크기', `${(statSync(file).size / 1024 / 1024).toFixed(1)} MB`]);
  conn.close();
  rmSync(dir, { recursive: true, force: true });

  const mem = process.memoryUsage();
  rows.push(['메모리(힙 사용)', `${Math.round(mem.heapUsed / 1024 / 1024)} MB`]);
  const width = Math.max(...rows.map(([n]) => n.length));
  console.log(`\n성능 측정 결과 (헌금 ${made.donations.toLocaleString('ko-KR')}건, ${made.months}달)\n${rows.map(([n, v]) => `${n.padEnd(width)}  ${v}`).join('\n')}`);
}, 60 * 60 * 1000);
