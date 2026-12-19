// main의 장부 저장소 연결부(electron/ledgerDb.cjs): 암호화한 임시 파일로 열쇠 확인·역할 바꿔 넣기·새로 시작을 시험합니다.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NOT_ALLOWED } from './auth/roles';

type LedgerDb = {
  file: string;
  open(key: Buffer): void;
  close(): void;
  opensWith(key: Buffer): boolean;
  retire(stamp: string): void;
  call(method: string, args: unknown[], role: string | null): unknown;
};
const { createLedgerDb } = createRequire(import.meta.url)('../../electron/ledgerDb.cjs') as { createLedgerDb(o: { dir: string }): LedgerDb };

const dirs: string[] = [];
const opened: LedgerDb[] = [];
function make(): LedgerDb {
  const dir = mkdtempSync(join(tmpdir(), 'steward-ledgerdb-'));
  dirs.push(dir);
  const l = createLedgerDb({ dir });
  opened.push(l);
  return l;
}
afterEach(() => {
  for (const l of opened.splice(0)) l.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const row = { id: 'a', date: '2026-01-04', memberId: null, donorDisplayName: '무명', familyGroupIdSnapshot: null, offeringTypeId: 't1', amount: 1000, createdAt: 'c' };
const put = { key: 'donations_2026-01', value: null, rowOps: { puts: [row], deletes: [] } };

describe('장부 저장소 파일(main)', () => {
  it('열쇠로 암호화해 쓰고, 다른 열쇠로는 열리지 않는다', () => {
    const key = randomBytes(32);
    const l = make();
    l.open(key);
    l.call('commit', [[put], {}], 'admin');
    l.close();
    expect(readFileSync(l.file).subarray(0, 16).toString('latin1')).not.toContain('SQLite format 3');
    expect(l.opensWith(randomBytes(32))).toBe(false);
    expect(() => l.open(randomBytes(32))).toThrow(expect.objectContaining({ code: 'SQLITE_NOTADB' }));
    l.open(key);
    expect(l.call('readMonth', ['2026-01'], 'viewer')).toHaveLength(1);
  });

  it('쓰기의 역할은 화면이 보낸 값이 아니라 로그인 정보로 정한다', () => {
    const l = make();
    l.open(randomBytes(32));
    expect(() => l.call('commit', [[put], {}, 'admin'], 'viewer')).toThrow(NOT_ALLOWED);
    expect(l.call('readMonth', ['2026-01'], 'viewer')).toEqual([]);
    l.call('commit', [[put], {}, 'viewer'], 'finance');
    expect(l.call('readMonth', ['2026-01'], 'viewer')).toHaveLength(1);
  });

  it('관리자 전용·백업 권한 작업과 모르는 작업은 거절한다', () => {
    const l = make();
    l.open(randomBytes(32));
    expect(() => l.call('wipeAll', [], 'finance')).toThrow(NOT_ALLOWED);
    expect(() => l.call('clearManualDirty', [['2026']], 'viewer')).toThrow(NOT_ALLOWED);
    l.call('clearManualDirty', [['2026']], 'finance');
    expect(() => l.call('constructor', [], 'admin')).toThrow('알 수 없는 저장소 작업');
  });

  it('새로 시작은 파일을 지우지 않고 .old로 남긴다', () => {
    const l = make();
    l.open(randomBytes(32));
    l.call('commit', [[put], {}], 'admin');
    l.retire('20260101_000000');
    expect(existsSync(l.file)).toBe(false);
    expect(readdirSync(join(l.file, '..')).some((n) => n === 'ledger.db.20260101_000000.old')).toBe(true);
    expect(() => l.call('readMonth', ['2026-01'], 'admin')).toThrow(expect.objectContaining({ code: 'LEDGER_CLOSED' }));
  });
});
