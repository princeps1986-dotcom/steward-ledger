// @vitest-environment node
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const req = createRequire(import.meta.url);
interface Who {
  sub: string;
  email: string;
  role: string;
}
const { createAuth } = req('../../electron/auth.cjs') as {
  createAuth(o: { login(f: { email: string; password: string }): Promise<Who> }): {
    login(f: { email: string; password: string }): Promise<Who>;
    logout(): void;
    lock(): void;
    unlock(): void;
    session(): Who | null;
    status(): { email: string | null; role: string | null; locked: boolean };
  };
};
const { createDataKeyStore } = req('../../electron/dataKey.cjs') as {
  createDataKeyStore(o: { safeStorage: FakeSafeStorage; dir: string; log: { warn(...a: unknown[]): void }; stamp(): string }): {
    getDataKey(): Promise<Buffer>;
    replaceUnreadable(): Promise<Buffer>;
    getAnchor(): Promise<{ state: string; admins: unknown[] | null; sealed: boolean }>;
    setAnchor(a: { admins: unknown[]; sealed: boolean }): Promise<void>;
  };
};

describe('로그인 상태(electron/auth.cjs)', () => {
  const A = { sub: 's-a', email: 'a@church.org', role: 'admin' };
  const auth = () =>
    createAuth({
      login: async (f) => {
        if (f.password !== 'ok') throw new Error('비밀번호가 맞지 않습니다.');
        return A;
      },
    });

  it('로그인하면 계정을 두고, 로그아웃하면 지운다', async () => {
    const a = auth();
    expect(a.status()).toEqual({ email: null, role: null, locked: false });
    expect(await a.login({ email: A.email, password: 'ok' })).toEqual(A);
    expect(a.status()).toEqual({ email: A.email, role: 'admin', locked: false });
    a.logout();
    expect(a.session()).toBeNull();
  });

  it('로그인에 실패하면 이전 로그인도 남기지 않는다', async () => {
    const a = auth();
    await a.login({ email: A.email, password: 'ok' });
    await expect(a.login({ email: A.email, password: 'bad' })).rejects.toThrow('맞지 않습니다');
    expect(a.session()).toBeNull();
  });

  it('잠금은 로그인해 있을 때만 걸리고, 풀거나 다시 로그인하면 풀린다', async () => {
    const a = auth();
    a.lock();
    expect(a.status().locked).toBe(false);
    await a.login({ email: A.email, password: 'ok' });
    a.lock();
    expect(a.status().locked).toBe(true);
    a.unlock();
    expect(a.status().locked).toBe(false);
    a.lock();
    await a.login({ email: A.email, password: 'ok' });
    expect(a.status().locked).toBe(false);
  });
});

interface FakeSafeStorage {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(t: string): Promise<Buffer>;
  decryptStringAsync(b: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
}
const PREFIX = 'ENC:';
function fakeStorage() {
  const state = { available: true, reEncrypt: false };
  const storage: FakeSafeStorage = {
    isAsyncEncryptionAvailable: async () => state.available,
    encryptStringAsync: async (t) => Buffer.from(PREFIX + t),
    decryptStringAsync: async (b) => {
      const s = b.toString();
      if (!s.startsWith(PREFIX)) throw new Error('decrypt 실패');
      return { result: s.slice(PREFIX.length), shouldReEncrypt: state.reEncrypt };
    },
  };
  return { storage, state };
}
const tmp = () => mkdtempSync(join(tmpdir(), 'steward-datakey-'));
const store = (dir: string, storage: FakeSafeStorage) => createDataKeyStore({ safeStorage: storage, dir, log: { warn: vi.fn() }, stamp: () => '20261124_000000' });

describe('데이터 열쇠(electron/dataKey.cjs)', () => {
  it('처음에는 만들어 잠가 두고, 다시 열면 같은 열쇠를 쓴다(임시 파일 없음)', async () => {
    const dir = tmp();
    const { storage } = fakeStorage();
    const a = await store(dir, storage).getDataKey();
    expect(a).toHaveLength(32);
    expect(readdirSync(dir)).toEqual(['data-key.bin']);
    expect(readFileSync(join(dir, 'data-key.bin')).toString().startsWith(PREFIX)).toBe(true);
    expect((await store(dir, storage).getDataKey()).equals(a)).toBe(true);
  });

  it('동시에 불러도 열쇠는 하나만 만든다', async () => {
    const s = store(tmp(), fakeStorage().storage);
    const [a, b] = await Promise.all([s.getDataKey(), s.getDataKey()]);
    expect(a.equals(b)).toBe(true);
  });

  it('풀 수 없으면 새로 만들지 않고 오류를 던지며 파일을 그대로 둔다', async () => {
    const dir = tmp();
    writeFileSync(join(dir, 'data-key.bin'), 'other-pc-garbage');
    await expect(store(dir, fakeStorage().storage).getDataKey()).rejects.toMatchObject({ code: 'DATA_KEY_UNREADABLE' });
    expect(readdirSync(dir)).toEqual(['data-key.bin']);
    expect(readFileSync(join(dir, 'data-key.bin'), 'utf8')).toBe('other-pc-garbage');
  });

  it('replaceUnreadable: 풀 수 없는 열쇠는 .old로 남기고 새로 만들고, 멀쩡한 열쇠는 그대로 둔다', async () => {
    const dir = tmp();
    const { storage } = fakeStorage();
    const good = await store(dir, storage).getDataKey();
    expect((await store(dir, storage).replaceUnreadable()).equals(good)).toBe(true); // 멀쩡하면 바꾸지 않음
    expect(readdirSync(dir)).toEqual(['data-key.bin']);

    writeFileSync(join(dir, 'data-key.bin'), 'other-pc-garbage');
    const s = store(dir, storage);
    await expect(s.getDataKey()).rejects.toMatchObject({ code: 'DATA_KEY_UNREADABLE' });
    const fresh = await s.replaceUnreadable();
    expect(fresh).toHaveLength(32);
    expect(fresh.equals(good)).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(['data-key.bin', 'data-key.bin.20261124_000000.old']);
    expect(readFileSync(join(dir, 'data-key.bin.20261124_000000.old'), 'utf8')).toBe('other-pc-garbage');
    expect((await store(dir, storage).getDataKey()).equals(fresh)).toBe(true);
  });

  it('길이가 틀린 열쇠도 풀 수 없는 것으로 본다', async () => {
    const dir = tmp();
    writeFileSync(join(dir, 'data-key.bin'), PREFIX + Buffer.from('short').toString('base64'));
    await expect(store(dir, fakeStorage().storage).getDataKey()).rejects.toMatchObject({ code: 'DATA_KEY_UNREADABLE' });
  });

  it('앵커: 파일이 없으면 none(만들지 않음), 풀 수 없으면 lost', async () => {
    const dir = tmp();
    const { storage } = fakeStorage();
    expect(await store(dir, storage).getAnchor()).toMatchObject({ state: 'none' });
    expect(readdirSync(dir)).toEqual([]);
    writeFileSync(join(dir, 'data-key.bin'), 'other-pc-garbage');
    expect(await store(dir, storage).getAnchor()).toMatchObject({ state: 'lost' });
  });

  it('예전 형식 열쇠도 읽고, 앵커를 적어도 열쇠 값은 그대로이며 사본을 남기지 않는다', async () => {
    const dir = tmp();
    const { storage } = fakeStorage();
    const key = randomBytes(32);
    writeFileSync(join(dir, 'data-key.bin'), PREFIX + key.toString('base64')); // 예전 형식
    const s = store(dir, storage);
    expect((await s.getDataKey()).equals(key)).toBe(true);
    expect(await s.getAnchor()).toEqual({ state: 'ok', admins: null, sealed: false, recovery: null });
    const admins = [{ sub: 'sub-a', email: 'a@b.co' }];
    await s.setAnchor({ admins, sealed: true });
    expect((await s.getDataKey()).equals(key)).toBe(true);
    const again = store(dir, storage); // 다시 켜도 같은 열쇠·앵커
    expect((await again.getDataKey()).equals(key)).toBe(true);
    expect(await again.getAnchor()).toEqual({ state: 'ok', admins, sealed: true, recovery: null });
    expect(readdirSync(dir)).toEqual(['data-key.bin']); // 예전 형식 사본(.old)·임시 파일 없음
  });

  it('앵커: 파일이 없으면 열쇠를 만들어 적는다', async () => {
    const dir = tmp();
    const s = store(dir, fakeStorage().storage);
    await s.setAnchor({ admins: [], sealed: true });
    expect(await s.getAnchor()).toEqual({ state: 'ok', admins: [], sealed: true, recovery: null });
    expect(await s.getDataKey()).toHaveLength(32);
  });

  it('앵커: 예전 버전의 복구 코드 해시도 그대로 보관하고, 다시 켜도 읽는다', async () => {
    const dir = tmp();
    const { storage } = fakeStorage();
    const recovery = { salt: 'c2FsdA==', hash: 'aGFzaA==' };
    await store(dir, storage).setAnchor({ admins: [], sealed: true, recovery } as never);
    expect(await store(dir, storage).getAnchor()).toMatchObject({ state: 'ok', recovery });
  });

  it('앵커: 다시 쓴 내용이 풀리지 않거나 열쇠가 다르면 파일을 바꾸지 않는다', async () => {
    const dir = tmp();
    const { storage } = fakeStorage();
    const s = store(dir, storage);
    await s.getDataKey();
    const before = readFileSync(join(dir, 'data-key.bin'));
    storage.encryptStringAsync = async () => Buffer.from(PREFIX + 'broken');
    await expect(s.setAnchor({ admins: [], sealed: true })).rejects.toThrow('확인에 실패');
    expect(readFileSync(join(dir, 'data-key.bin')).equals(before)).toBe(true);
  });

  it('보안 저장소를 쓸 수 없으면 열쇠를 만들지 않는다', async () => {
    const dir = tmp();
    const { storage, state } = fakeStorage();
    state.available = false;
    await expect(store(dir, storage).getDataKey()).rejects.toMatchObject({ code: 'DATA_KEY_UNAVAILABLE' });
    expect(readdirSync(dir)).toEqual([]);
  });

  it('운영체제가 다시 잠그라고 하면 같은 열쇠를 새로 잠근다', async () => {
    const dir = tmp();
    const { storage, state } = fakeStorage();
    const a = await store(dir, storage).getDataKey();
    state.reEncrypt = true;
    expect((await store(dir, storage).getDataKey()).equals(a)).toBe(true);
  });
});
