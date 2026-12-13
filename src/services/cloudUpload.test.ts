// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; redirect: string }) => Promise<{ status: number; json(): Promise<unknown> }>;
interface Store {
  status(): Promise<{ configured: boolean; endpoint: string; clientId: string }>;
  saveConfig(f: { endpoint: string; clientId: string; clientSecret: string }): Promise<void>;
  upload(key: string, body: string): Promise<{ ok: true; key: string }>;
  health(): Promise<{ ok: true }>;
  verifyList(op: 'add' | 'remove', email: string): Promise<{ ok?: true; skipped?: true }>;
}
const req = createRequire(import.meta.url);
const { createCloudStore, checkReport, MAX_BYTES } = req('../../electron/cloudUpload.cjs') as {
  createCloudStore(o: { dir: string; seal(t: string): Promise<Buffer>; open(b: Buffer): Promise<string>; fetch: Fetch; log: unknown }): Store;
  checkReport(key: string, body: unknown): string;
  MAX_BYTES: number;
};

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
// 가짜 DPAPI: 뒤집어서 저장(평문이 파일에 그대로 남지 않는지 확인용)
const seal = async (t: string) => Buffer.from([...Buffer.from(t)].reverse());
const open = async (b: Buffer) => Buffer.from([...b].reverse()).toString();
const quiet = { info() {}, warn() {} };
function setup(respond: (url: string) => { status: number; body?: unknown } | Error = () => ({ status: 200, body: { ok: true } })) {
  const dir = mkdtempSync(join(tmpdir(), 'cloud-'));
  dirs.push(dir);
  const fetch = vi.fn<Fetch>(async (url) => {
    const r = respond(url);
    if (r instanceof Error) throw r;
    return { status: r.status, json: async () => r.body };
  });
  return { dir, fetch, store: createCloudStore({ dir, seal, open, fetch, log: quiet }) };
}
const weekly = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ schema: 1, kind: 'weekly', period: { start: '2026-12-06', end: '2026-12-12', label: '' }, columns: [], rows: [], ...over });
const KEY = 'weekly/2026-12-06_2026-12-12.json';
const CONFIG = { endpoint: 'https://reports.example.workers.dev/', clientId: 'id.access', clientSecret: 'top-secret' };

describe('보고서 클라우드 업로드(electron/cloudUpload.cjs)', () => {
  it('연결 정보는 잠가 저장하고, 상태에는 비밀값을 돌려주지 않는다', async () => {
    const { dir, store } = setup();
    expect(await store.status()).toEqual({ configured: false, endpoint: '', clientId: '' });
    await store.saveConfig(CONFIG);
    expect(readFileSync(join(dir, 'cloud-config.bin')).toString()).not.toContain('top-secret');
    const s = await store.status();
    expect(s).toEqual({ configured: true, endpoint: 'https://reports.example.workers.dev', clientId: 'id.access' });
    expect(JSON.stringify(s)).not.toContain('top-secret');
  });

  it('비밀값을 비우고 저장하면 예전 비밀값을 그대로 쓴다', async () => {
    const { store, fetch } = setup();
    await store.saveConfig(CONFIG);
    await store.saveConfig({ ...CONFIG, clientId: 'id2', clientSecret: '' });
    await store.health();
    expect(fetch.mock.calls[0][1].headers).toMatchObject({ 'CF-Access-Client-Id': 'id2', 'CF-Access-Client-Secret': 'top-secret' });
  });

  it('https가 아닌 주소와 빈 토큰은 거절한다', async () => {
    const { store } = setup();
    await expect(store.saveConfig({ ...CONFIG, endpoint: 'http://reports.example.com' })).rejects.toThrow('https://');
    await expect(store.saveConfig({ ...CONFIG, clientId: ' ' })).rejects.toThrow('토큰 ID');
    await expect(store.saveConfig({ ...CONFIG, clientSecret: '' })).rejects.toThrow('비밀값');
  });

  it('PUT으로 정해진 경로에 토큰 헤더를 붙여 올리고, 돌려보내기(로그인 화면)는 따라가지 않는다', async () => {
    const { store, fetch } = setup();
    await store.saveConfig(CONFIG);
    expect(await store.upload(KEY, weekly())).toEqual({ ok: true, key: KEY });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(`https://reports.example.workers.dev/api/reports/${KEY}`);
    expect(init).toMatchObject({ method: 'PUT', redirect: 'error', headers: { 'CF-Access-Client-Id': 'id.access', 'CF-Access-Client-Secret': 'top-secret', 'content-type': 'application/json' } });
  });

  it('응답 코드마다 알맞은 문구', async () => {
    for (const [status, text] of [[403, '인증에 실패'], [401, '인증에 실패'], [413, '너무 큽니다'], [500, '코드 500']] as const) {
      const { store } = setup(() => ({ status }));
      await store.saveConfig(CONFIG);
      await expect(store.upload(KEY, weekly())).rejects.toThrow(text);
    }
    const redirected = setup(() => new Error('Attempted to redirect, but redirect policy was error'));
    await redirected.store.saveConfig(CONFIG);
    await expect(redirected.store.upload(KEY, weekly())).rejects.toThrow('인증에 실패');
    const offline = setup(() => new TypeError('fetch failed'));
    await offline.store.saveConfig(CONFIG);
    await expect(offline.store.upload(KEY, weekly())).rejects.toThrow('인터넷 연결');
  });

  it('연결 정보가 없으면 올리지 않는다', async () => {
    const { store, fetch } = setup();
    await expect(store.upload(KEY, weekly())).rejects.toThrow('연결 정보가 없습니다');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('잘못된 이름·크기·모양은 보내기 전에 거절한다', () => {
    expect(checkReport(KEY, weekly())).toBe('');
    expect(checkReport('monthly/2026-12.json', JSON.stringify({ schema: 1, kind: 'monthly', period: { start: '2026-12-01' }, columns: [], rows: [] }))).toBe('');
    expect(checkReport('../secret.json', weekly())).toContain('이름');
    expect(checkReport('weekly/2026-12-13_2026-12-19.json', weekly())).toContain('형식'); // 이름과 기간이 다름
    expect(checkReport(KEY, weekly({ schema: 2 }))).toContain('형식');
    expect(checkReport(KEY, weekly({ kind: 'monthly' }))).toContain('형식');
    expect(checkReport(KEY, '{')).toContain('형식');
    expect(checkReport(KEY, 'x'.repeat(MAX_BYTES + 1))).toContain('너무 큽니다');
  });

  it('[연결 확인]은 열람 웹사이트의 응답일 때만 통과', async () => {
    const ok = setup();
    await ok.store.saveConfig(CONFIG);
    expect(await ok.store.health()).toEqual({ ok: true });
    expect(ok.fetch.mock.calls[0][0]).toBe('https://reports.example.workers.dev/api/health');
    const other = setup(() => ({ status: 200, body: '<html>' }));
    await other.store.saveConfig(CONFIG);
    await expect(other.store.health()).rejects.toThrow('응답이 아닙니다');
  });

  it('본인 확인 목록: 연결이 없으면 건너뛰고, 있으면 PUT·DELETE로 보내며 보고서 웹의 거절 사유를 그대로 알린다', async () => {
    const { store, fetch } = setup((url) => (url.includes('bad%40') ? { status: 502, body: { error: 'Cloudflare 확인 목록을 바꾸지 못했습니다(500).' } } : url.includes('old%40') ? { status: 404 } : { status: 200, body: { ok: true } }));
    expect(await store.verifyList('add', 'a@b.c')).toEqual({ skipped: true });
    expect(fetch).not.toHaveBeenCalled();
    await store.saveConfig(CONFIG);
    expect(await store.verifyList('add', 'a@b.c')).toEqual({ ok: true });
    expect(fetch.mock.calls[0][0]).toBe('https://reports.example.workers.dev/api/verify-emails/a%40b.c');
    expect(fetch.mock.calls[0][1]).toMatchObject({ method: 'PUT', headers: { 'CF-Access-Client-Id': 'id.access' } });
    await store.verifyList('remove', 'a@b.c');
    expect(fetch.mock.calls[1][1].method).toBe('DELETE');
    await expect(store.verifyList('add', 'bad@b.c')).rejects.toThrow('(500)');
    await expect(store.verifyList('add', 'old@b.c')).rejects.toThrow('새 버전 배포');
  });
});
