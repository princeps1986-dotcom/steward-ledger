import { mkdirSync, mkdtempSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const { resolveUserDataDir, staleTemps, backupsToPrune, fullBackups, oldPcKeyFiles } = createRequire(import.meta.url)('../../electron/dataPaths.cjs') as {
  resolveUserDataDir(appData: string): string;
  staleTemps(names: string[]): string[];
  backupsToPrune(names: string[], made: string): string[];
  fullBackups(names: string[]): string[];
  oldPcKeyFiles(names: string[]): string[];
};
const { parseRestoreLog } = createRequire(import.meta.url)('../../electron/restoreLog.cjs') as {
  parseRestoreLog(e: unknown): { stage: string; entry: Record<string, unknown> } | null;
};

describe('자동 백업 보관 개수 정리', () => {
  it('지우는 것은 임시 파일과 개수를 넘은 오래된 .slbk뿐이고, 예전 직접 백업(.json)과 연도 백업은 남긴다', () => {
    const close = Array.from({ length: 12 }, (_, i) => `backup_202601${String(i + 1).padStart(2, '0')}_000000.slbk`);
    const periodic = Array.from({ length: 5 }, (_, i) => `autosave_2026010${i + 1}_000000.slbk`);
    const keep = ['backup_20200101_000000.json', 'backup_20200102_000000.json.gz', 'backup_2025_20260101_000000.slbk', 'emergency_before_reset_20260101_000000.slbk'];
    const names = [...keep, ...close, ...periodic, 'autosave_20260101_000000.slbk.tmp'];
    // 같은 종류만 정리하고, 임시 파일은 다른 백업이 쓰고 있을 수 있어 앱 시작 때만 지운다
    expect(backupsToPrune(names, close[11]).sort()).toEqual([close[0], close[1]]);
    expect(backupsToPrune(names, periodic[4]).sort()).toEqual([periodic[0], periodic[1]]);
    expect(staleTemps(names)).toEqual(['autosave_20260101_000000.slbk.tmp']);
    expect(fullBackups(names)).toEqual([...close].reverse());
  });

  it('PC 시계가 과거로 돌아가도 방금 만든 백업은 지우지 않는다', () => {
    const close = ['06', '07', '08', '09', '10', '11'].map((m) => `backup_2026${m}28_000000.slbk`);
    const recent = Array.from({ length: 10 }, (_, i) => `backup_202612${String(i + 1).padStart(2, '0')}_000000.slbk`);
    const periodic = ['1', '2', '3'].map((n) => `autosave_2026120${n}_000000.slbk`);
    const [made, madePeriodic] = ['backup_20200101_000000.slbk', 'autosave_20200101_000000.slbk'];
    const names = [...close, ...recent, ...periodic, made, madePeriodic];
    expect(backupsToPrune(names, made)).not.toContain(made);
    expect(backupsToPrune(names, madePeriodic)).toEqual([]);
  });

  it('최근 10개가 모두 이번 달이어도 최근 6개월의 달마다 마지막 종료 백업은 남긴다', () => {
    const months = ['202604', '202605', '202606', '202607', '202608', '202609', '202610'];
    const old = months.flatMap((m) => [`backup_${m}01_000000.slbk`, `backup_${m}20_000000.slbk`]);
    const recent = Array.from({ length: 10 }, (_, i) => `backup_202611${String(i + 1).padStart(2, '0')}_000000.slbk`);
    const out = backupsToPrune([...old, ...recent], recent[9]);
    // 11월(최근 10개에 포함)과 6~10월의 20일 백업이 남고, 4·5월과 달마다 1일 백업은 지운다
    const kept = [...old, ...recent].filter((n) => !out.includes(n));
    expect(kept.sort()).toEqual([...['202606', '202607', '202608', '202609', '202610'].map((m) => `backup_${m}20_000000.slbk`), ...recent].sort());
  });
});

describe('복원 기록 검사', () => {
  it('파일 이름·연도·건수만 받아 넘기고, 형식이 틀리면 버린다', () => {
    expect(parseRestoreLog({ stage: 'done', file: 'b.slbk', years: ['2025'], count: 3, addedMembers: 1, addedTypes: 0, extra: '이름' })).toEqual({
      stage: 'done',
      entry: { file: 'b.slbk', years: ['2025'], count: 3, current: undefined, addedMembers: 1, addedTypes: 0, error: undefined },
    });
    expect(parseRestoreLog({ stage: 'hack', file: 'b', years: [] })).toBeNull();
    expect(parseRestoreLog({ stage: 'start', file: 'b', years: ['25'] })).toBeNull();
    expect(parseRestoreLog({ stage: 'start', file: 'b', years: ['2025'], count: -1 })).toBeNull();
    expect(parseRestoreLog({ stage: 'fail', file: 'b', years: ['2025'], error: 'x'.repeat(501) })).toBeNull();
    expect(parseRestoreLog(null)).toBeNull();
  });
});

const tmp = () => mkdtempSync(join(tmpdir(), 'steward-'));

describe('데이터 폴더는 영문 경로', () => {
  it('새 설치는 StewardLedger를 쓴다', () => {
    const appData = tmp();
    expect(resolveUserDataDir(appData)).toBe(join(appData, 'StewardLedger'));
  });

  it('이전 한글 폴더의 데이터는 새 폴더로 옮겨 그대로 이어 쓴다', () => {
    const appData = tmp();
    mkdirSync(join(appData, '교회헌금회계', 'IndexedDB'), { recursive: true });
    writeFileSync(join(appData, '교회헌금회계', 'IndexedDB', 'data'), 'x');
    const dir = resolveUserDataDir(appData);
    expect(dir).toBe(join(appData, 'StewardLedger'));
    expect(existsSync(join(dir, 'IndexedDB', 'data'))).toBe(true);
    expect(existsSync(join(appData, '교회헌금회계'))).toBe(false);
  });

  it('새 폴더에 이미 데이터가 있으면 건드리지 않는다', () => {
    const appData = tmp();
    mkdirSync(join(appData, 'StewardLedger', 'IndexedDB'), { recursive: true });
    mkdirSync(join(appData, '교회헌금회계', 'IndexedDB'), { recursive: true });
    expect(resolveUserDataDir(appData)).toBe(join(appData, 'StewardLedger'));
    expect(existsSync(join(appData, '교회헌금회계'))).toBe(true);
  });

  it('새 폴더에 장부 저장소 파일(ledger.db)만 있어도 데이터가 있는 것으로 보고 지우지 않는다', () => {
    const appData = tmp();
    mkdirSync(join(appData, 'StewardLedger'), { recursive: true });
    writeFileSync(join(appData, 'StewardLedger', 'ledger.db'), 'x');
    mkdirSync(join(appData, '교회헌금회계', 'IndexedDB'), { recursive: true });
    expect(resolveUserDataDir(appData)).toBe(join(appData, 'StewardLedger'));
    expect(existsSync(join(appData, 'StewardLedger', 'ledger.db'))).toBe(true);
  });

  it('새 폴더가 데이터 없이 껍데기만 있어도 이전 데이터를 옮겨 온다', () => {
    const appData = tmp();
    mkdirSync(join(appData, 'StewardLedger', 'Cache'), { recursive: true });
    mkdirSync(join(appData, '교회헌금회계', 'IndexedDB'), { recursive: true });
    const dir = resolveUserDataDir(appData);
    expect(existsSync(join(dir, 'IndexedDB'))).toBe(true);
  });
});


describe('예전 PC 키 파일', () => {
  it('풀지 못해 남긴 .old 키만 최근 것부터 고르고, 지금 키와 다른 파일은 고르지 않는다', () => {
    const names = ['backup-key.bin', 'backup-key.bin.20250101_000000.old', 'backup-key.bin.20260101_000000.old', 'backup-key.bin.tmp', 'x.old'];
    expect(oldPcKeyFiles(names)).toEqual(['backup-key.bin.20260101_000000.old', 'backup-key.bin.20250101_000000.old']);
  });
});
