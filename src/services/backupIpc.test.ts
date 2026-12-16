// @vitest-environment node
import { createRequire } from 'node:module';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const req = createRequire(import.meta.url);
const fs = req('node:fs');
const { registerBackupIpc } = req('../../electron/backupIpc.cjs');

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
let dir: string;
let call: (name: string, ...args: unknown[]) => Promise<unknown>;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'backup-ipc-'));
  const handlers = new Map<string, Handler>();
  registerBackupIpc({
    app: { getPath: () => dir, isPackaged: true },
    ipcMain: {},
    dialog: {},
    BrowserWindow: {},
    safeStorage: {
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (s: string) => Buffer.from(s),
      decryptStringAsync: async (b: Buffer) => ({ result: b.toString(), shouldReEncrypt: false }),
    },
    log: { info() {}, warn() {}, error() {} },
    handle: (name: string, fn: Handler) => handlers.set(name, fn),
    roleIs: async () => true,
    stamp: () => '20261215_120000',
    notAllowed: '권한 없음',
    timeoutMs: 1000,
  });
  call = async (name, ...args) => handlers.get(name)!({}, ...args);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const files = () => readdirSync(path.join(dir, 'backup'));
const bigLine = () => `${randomBytes(3_000_000).toString('base64')}\n`;

it('쓰고 끝내면 검증된 백업 파일만 남는다', async () => {
  const id = await call('backup:begin', { kind: 'close' });
  await call('backup:write', id, '{"t":"members","data":[]}\n');
  await call('backup:end', id);
  expect(files()).toEqual(['backup_20261215_120000.slbk']);
});

it('쓰다가 디스크가 가득 차면 멈추지 않고 오류로 끝난다', async () => {
  vi.spyOn(fs, 'createWriteStream').mockImplementation(
    () => new Writable({ write: (_c, _e, cb) => void setTimeout(() => cb(new Error('ENOSPC')), 1) }),
  );
  const id = await call('backup:begin', { kind: 'periodic' });
  const run = async () => {
    for (let i = 0; i < 5; i++) await call('backup:write', id, bigLine());
  };
  await expect(run()).rejects.toThrow('ENOSPC');
}, 5000);

it('쓰다가 취소하면 임시 파일을 지우고 그 백업에는 더 쓸 수 없다', async () => {
  const id = await call('backup:begin', { kind: 'periodic' });
  await call('backup:write', id, bigLine());
  await call('backup:abort', id);
  expect(files()).toEqual([]);
  await expect(call('backup:write', id, 'x\n')).rejects.toThrow('취소');
});

it('백업 폴더가 없으면 빈 목록, 있는데 읽지 못하면 오류로 알린다', async () => {
  expect(await call('backup:list-auto')).toEqual([]);
  fs.writeFileSync(path.join(dir, 'backup'), ''); // 폴더 자리에 파일: 읽기 실패
  await expect(call('backup:list-auto')).rejects.toThrow();
});

it('전체 복원용 목록은 최근 것부터 표식으로만 주고, 표식으로는 백업 폴더의 종료 백업만 열린다', async () => {
  const id = await call('backup:begin', { kind: 'close' });
  await call('backup:write', id, '{"t":"members","data":[]}\n');
  await call('backup:end', id);
  fs.copyFileSync(path.join(dir, 'backup', files()[0]), path.join(dir, 'backup', 'backup_20261214_120000.slbk'));
  expect(await call('backup:list-auto')).toEqual(['backup_20261215_120000.slbk', 'backup_20261214_120000.slbk'].map((name) => ({ path: `auto:${name}`, name })));
  expect(await call('backup:verify-file', 'auto:backup_20261214_120000.slbk')).toBe('');
  expect(await call('backup:verify-file', 'auto:../backup-key.bin')).toBeNull();
  expect(await call('backup:verify-file', 'auto:C:/x/backup_20261214_120000.slbk')).toBeNull();
});
