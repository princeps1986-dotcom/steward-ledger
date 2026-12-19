// @vitest-environment node
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

type Res = { status: number; json(): Promise<unknown> };
type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<Res>;
const { verifyAccessJwt, createVerifyList, createVerifiedEmails } = createRequire(import.meta.url)('../../electron/emailVerify.cjs') as {
  verifyAccessJwt(token: string, o: { teamDomain: string; aud: string; fetch: Fetch; now?: number }): Promise<string>;
  createVerifyList(o: { dir: string; seal(t: string): Promise<Buffer>; open(b: Buffer): Promise<string>; fetch: Fetch; log: unknown; accountId?: string; listId?: string }): {
    status(): Promise<{ ready: boolean; configured: boolean }>;
    saved(): Promise<boolean>;
    saveToken(t: string, emails?: string[]): Promise<number>;
    edit(op: 'add' | 'remove', email: string): Promise<{ ok?: true; skipped?: true }>;
  };
  createVerifiedEmails(o: { ttl?: number; now?: () => number }): { grant(e: string): void; take(e: string): boolean; clear(): void };
};

const TEAM = 'https://church.cloudflareaccess.com';
const AUD = 'verify-aud';
const NOW = Date.UTC(2026, 11, 13);
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' };
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
/** Access 표 흉내: 기본은 맞는 표, over로 한 가지씩 틀리게 */
function jwt(over: Record<string, unknown> = {}, { key = privateKey, kid = 'k1', alg = 'RS256' } = {}) {
  const head = b64({ alg, kid, typ: 'JWT' });
  const body = b64({ iss: TEAM, aud: [AUD], email: 'Me@Church.kr', exp: NOW / 1000 + 600, nbf: NOW / 1000 - 5, ...over });
  return `${head}.${body}.${sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key).toString('base64url')}`;
}
const certs = vi.fn<Fetch>(async (url) => (url === `${TEAM}/cdn-cgi/access/certs` ? { status: 200, json: async () => ({ keys: [jwk] }) } : { status: 404, json: async () => null }));
const check = (token: string) => verifyAccessJwt(token, { teamDomain: `${TEAM}/`, aud: AUD, fetch: certs, now: NOW });

describe('Access 로그인 표 검증(electron/emailVerify.cjs)', () => {
  it('팀 도메인 열쇠로 서명이 맞고 발급자·대상 앱·시각이 맞으면 소문자 이메일을 돌려준다', async () => {
    expect(await check(jwt())).toBe('me@church.kr');
    expect(await check(jwt({ aud: AUD }))).toBe('me@church.kr'); // aud가 문자열이어도
  });

  it('다른 열쇠·다른 팀·다른 앱·만료·이메일 없는 표(서비스 토큰)·서명 방식 바꾸기는 거절한다', async () => {
    await expect(check(jwt({}, { key: other.privateKey }))).rejects.toThrow('서명');
    await expect(check(jwt({}, { kid: 'x' }))).rejects.toThrow('열쇠');
    await expect(check(jwt({ iss: 'https://evil.cloudflareaccess.com' }))).rejects.toThrow('발급자');
    await expect(check(jwt({ aud: ['reports-aud'] }))).rejects.toThrow('대상 앱');
    await expect(check(jwt({ exp: NOW / 1000 - 1 }))).rejects.toThrow('만료');
    await expect(check(jwt({ email: undefined, common_name: 'x.access' }))).rejects.toThrow('이메일 없음');
    await expect(check(jwt({}, { alg: 'none' }))).rejects.toThrow('서명 방식');
    await expect(check('a.b')).rejects.toThrow('형식');
    // 내용만 바꿔치기하면 서명이 맞지 않음
    const [h, , sig] = jwt().split('.');
    await expect(check(`${h}.${b64({ iss: TEAM, aud: [AUD], email: 'boss@church.kr', exp: NOW / 1000 + 600 })}.${sig}`)).rejects.toThrow('서명');
  });
});

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const seal = async (t: string) => Buffer.from([...Buffer.from(t)].reverse());
const open = async (b: Buffer) => Buffer.from([...b].reverse()).toString();
const LIST = 'https://api.cloudflare.com/client/v4/accounts/acc/gateway/lists/lst';
/** 가짜 Cloudflare 목록 API(dup=true면 이미 있는 값 넣기를 400으로 거절) */
function listApi(start: string[] = [], { dup = false, token = 'good' } = {}) {
  const list = new Set(start);
  const fetch = vi.fn<Fetch>(async (url, init) => {
    if (init?.headers?.Authorization !== `Bearer ${token}`) return { status: 403, json: async () => ({}) };
    if (url === `${LIST}/items?per_page=1000`) return { status: 200, json: async () => ({ result: [...list].map((value) => ({ value })) }) };
    const b = JSON.parse(init?.body ?? '{}') as { append?: { value: string }[]; remove?: string[] };
    if (dup && b.append?.some((x) => list.has(x.value))) return { status: 400, json: async () => ({}) };
    b.append?.forEach((x) => list.add(x.value));
    b.remove?.forEach((x) => list.delete(x));
    return { status: 200, json: async () => ({ success: true }) };
  });
  const dir = mkdtempSync(join(tmpdir(), 'verify-list-'));
  dirs.push(dir);
  const store = createVerifyList({ dir, seal, open, fetch, log: { info() {}, warn() {} }, accountId: 'acc', listId: 'lst' });
  return { list, fetch, dir, store };
}

describe('확인 목록 넣기·빼기(electron/emailVerify.cjs)', () => {
  it('목록 설정이 없는 앱은 건너뛰고, 토큰이 없으면 알린다', async () => {
    const none = createVerifyList({ dir: tmpdir(), seal, open, fetch: vi.fn(), log: {} });
    expect(await none.status()).toEqual({ ready: false, configured: false });
    expect(await none.edit('add', 'a@b.c')).toEqual({ skipped: true });
    const { store } = listApi();
    expect(await store.status()).toEqual({ ready: true, configured: false });
    await expect(store.edit('add', 'a@b.c')).rejects.toThrow('API 토큰이 없습니다');
  });

  it('토큰 파일이 있으면 풀리지 않아도 saved는 true다(계정 저장소가 본인 확인을 계속 요구하게)', async () => {
    const { dir } = listApi();
    const store = createVerifyList({ dir, seal, open: async () => Promise.reject(new Error('다른 Windows')), fetch: vi.fn(), log: {}, accountId: 'acc', listId: 'lst' });
    expect(await store.saved()).toBe(false);
    writeFileSync(join(dir, 'verify-list.bin'), 'other-windows');
    expect(await store.status()).toEqual({ ready: true, configured: false }); // 풀리지 않아 토큰은 없는 것으로 보이지만
    expect(await store.saved()).toBe(true);
  });

  it('토큰은 목록을 읽어 본 뒤 잠가 저장하고, 넣기·빼기는 소문자 이메일로 한다', async () => {
    const { store, list, dir, fetch } = listApi();
    await expect(store.saveToken('bad')).rejects.toThrow('읽지 못했습니다');
    await store.saveToken(' good ');
    expect(readFileSync(join(dir, 'verify-list.bin')).toString()).not.toContain('good');
    expect(await store.status()).toEqual({ ready: true, configured: true });
    await store.edit('add', ' New@Church.kr ');
    expect([...list]).toEqual(['new@church.kr']);
    expect(fetch.mock.calls.at(-1)?.[1]?.method).toBe('PATCH');
    await store.edit('remove', 'new@church.kr');
    expect([...list]).toEqual([]);
  });

  it('토큰을 저장하면 기본 관리자·기존 계정 중 목록에 없는 이메일만 한 번에 넣는다', async () => {
    const { store, list, fetch } = listApi(['a@b.c']);
    expect(await store.saveToken('good', ['Boss@Church.kr', 'a@b.c', '', 'boss@church.kr'])).toBe(1);
    expect([...list]).toEqual(['a@b.c', 'boss@church.kr']);
    const patches = fetch.mock.calls.filter(([, init]) => init?.method === 'PATCH');
    expect(patches).toHaveLength(1);
    expect(await store.saveToken('good', ['a@b.c'])).toBe(0); // 모두 있으면 PATCH 없음
    expect(fetch.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1);
  });

  it('이미 있는 이메일 넣기는 성공으로 보고, 토큰이 거절되면 사유를 알린다', async () => {
    const t = listApi(['a@b.c'], { dup: true });
    await t.store.saveToken('good');
    expect(await t.store.edit('add', 'a@b.c')).toEqual({ ok: true });
    const revoked = listApi([], { token: 'good' });
    await revoked.store.saveToken('good');
    revoked.fetch.mockImplementation(async () => ({ status: 403, json: async () => ({}) }));
    await expect(revoked.store.edit('add', 'x@b.c')).rejects.toThrow('토큰이 거절');
  });
});

describe('본인 확인 기록(electron/emailVerify.cjs)', () => {
  it('확인한 이메일만, 시간 안에, 한 번만 쓰이고 로그인(clear)하면 모두 지운다', () => {
    let t = 0;
    const v = createVerifiedEmails({ ttl: 1000, now: () => t });
    expect(v.take('a@b.c')).toBe(false);
    v.grant(' A@b.c ');
    expect(v.take('other@b.c')).toBe(false);
    expect(v.take('a@B.c')).toBe(true);
    expect(v.take('a@b.c')).toBe(false); // 두 번째는 안 됨
    v.grant('a@b.c');
    t = 1000;
    expect(v.take('a@b.c')).toBe(false); // 시간이 지나면 무효
    v.grant('a@b.c');
    v.clear();
    expect(v.take('a@b.c')).toBe(false);
  });
});
