// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

type Role = 'admin' | 'finance' | 'viewer';
interface Form {
  email: string;
  password: string;
}
interface Store {
  lookup(email: string): Promise<{ state: string; isDefaultAdmin: boolean; waitSeconds?: number; emailCheck?: boolean }>;
  signUp(f: Form): Promise<void>;
  createPassword(f: Form & { emailVerified?: boolean }): Promise<void>;
  login(f: Form): Promise<{ sub: string; email: string; role: Role }>;
  verifyPassword(sub: string, pw: string): Promise<void>;
  changePassword(sub: string, current: string, next: string): Promise<void>;
  recover(f: { email: string; password: string; emailVerified?: boolean }): Promise<void>;
  list(): Promise<{ email: string; role: Role; disabled: boolean; pending: boolean; hasPassword: boolean; hasPin: boolean; isDefaultAdmin: boolean }[]>;
  approve(email: string, role: string, actor: string): Promise<void>;
  remove(email: string, actor: string): Promise<void>;
  resetPassword(email: string, actor: string): Promise<void>;
  setRole(email: string, role: string, actor: string): Promise<void>;
  setDisabled(email: string, disabled: boolean, actor: string): Promise<void>;
  log(): Promise<{ at: string; who: string; text: string; kind: string }[]>;
  rebuiltAt(): Promise<string | null>;
  ackRebuilt(actor: string): Promise<void>;
  current(sub: string): Promise<{ email: string; role: Role; disabled: boolean; isDefaultAdmin: boolean } | null>;
  setPin(sub: string, pin: string): Promise<void>;
  verifyPin(sub: string, pin: string): Promise<{ ok: boolean; left?: number; locked?: true; noPin?: true; disabled?: true }>;
}
const req = createRequire(import.meta.url);
interface Anchor {
  getAnchor(): Promise<unknown>;
  setAnchor(a: unknown): Promise<void>;
  replaceUnreadable(): Promise<Buffer>;
}
const { createUserStore, passwordProblem } = req('../../electron/userStore.cjs') as {
  createUserStore(o: {
    dir: string;
    now?: () => number;
    seal(t: string): Promise<Buffer>;
    open(b: Buffer): Promise<string>;
    anchor: { get(): Promise<unknown>; set(a: unknown): Promise<void> };
    defaultAdmin?: string;
    verifyListReady?: () => Promise<boolean>;
  }): Store;
  passwordProblem(pw: string): string | null;
};
const { createDataKeyStore } = req('../../electron/dataKey.cjs') as {
  createDataKeyStore(o: { safeStorage: unknown; dir: string; log: { warn(): void }; stamp(): string }): Anchor;
};

// 가짜 보안 저장소: 'ENC:' 머리가 붙은 것만 풀립니다(메모장으로 고친 파일은 풀리지 않는 것과 같음).
const ENC = 'ENC:';
const safeStorage = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async (t: string) => Buffer.from(ENC + t),
  decryptStringAsync: async (b: Buffer) => {
    const s = b.toString();
    if (!s.startsWith(ENC)) throw new Error('decrypt 실패');
    return { result: s.slice(ENC.length), shouldReEncrypt: false };
  },
};
const ADMIN = 'admin@church.org'; // 기본 관리자
const B = 'fin@church.org';
const C = 'second@church.org';
const PW = 'Passw0rd!';
const PW2 = 'N3w-secret';
const clock = { t: Date.UTC(2026, 10, 24) };
const dir = () => mkdtempSync(join(tmpdir(), 'steward-users-'));
/** 앱을 켤 때처럼 데이터 열쇠 저장소와 계정 목록을 새로 만듭니다(같은 폴더면 다시 켠 것과 같음). */
function boot(d: string, defaultAdmin = ADMIN, verifyListReady?: () => Promise<boolean>) {
  const keys = createDataKeyStore({ safeStorage, dir: d, log: { warn: () => undefined }, stamp: () => '20261124_000000' });
  const s = createUserStore({
    dir: d,
    now: () => clock.t,
    seal: (t) => safeStorage.encryptStringAsync(t),
    open: async (b) => (await safeStorage.decryptStringAsync(b)).result,
    anchor: { get: keys.getAnchor, set: keys.setAnchor },
    defaultAdmin,
    verifyListReady,
  });
  return { s, keys };
}
const open = (d: string, defaultAdmin = ADMIN) => boot(d, defaultAdmin).s;
const mk = (d = dir()) => ({ d, s: open(d) });

/** 기본 관리자가 비밀번호를 만들고 로그인한 상태에서 시작 */
async function withAdmin() {
  const m = mk();
  await m.s.createPassword({ email: ADMIN, password: PW });
  const me = await m.s.login({ email: ADMIN, password: PW });
  return { ...m, me };
}
/** 가입 신청 → 승인까지 한 계정을 만들고 로그인 */
async function addUser(s: Store, email: string, role: Role = 'finance') {
  await s.signUp({ email, password: PW });
  await s.approve(email, role, ADMIN);
  return s.login({ email, password: PW });
}

describe('디스크가 꽉 찼을 때', () => {
  it('비밀번호가 맞으면 기록을 못 써도 로그인·잠금 풀기가 되고, 틀리면 거절한다', async () => {
    const { s, me } = await withAdmin();
    const seal = safeStorage.encryptStringAsync;
    safeStorage.encryptStringAsync = async () => Promise.reject(new Error('ENOSPC'));
    try {
      expect(await s.login({ email: ADMIN, password: PW })).toMatchObject({ sub: me.sub, role: 'admin' });
      await s.verifyPassword(me.sub, PW);
      await expect(s.login({ email: ADMIN, password: PW2 })).rejects.toThrow();
      await expect(s.verifyPassword(me.sub, PW2)).rejects.toThrow();
    } finally {
      safeStorage.encryptStringAsync = seal;
    }
  });
});

describe('비밀번호 규칙', () => {
  it('8자 이상, 영문자·숫자·특수문자가 모두 있어야 하고 한글·빈칸은 안 된다', () => {
    expect(passwordProblem(PW)).toBeNull();
    expect(passwordProblem('Pa0!')).toContain('8자 이상');
    expect(passwordProblem('Password1')).toContain('모두');
    expect(passwordProblem('password!')).toContain('모두');
    expect(passwordProblem('12345678!')).toContain('모두');
    expect(passwordProblem('Pass word1!')).toContain('한글·빈칸');
    expect(passwordProblem('비밀번호Pass1!')).toContain('한글·빈칸');
  });
});

describe('처음 실행', () => {
  it('기본 관리자가 비밀번호를 만들어 관리자가 된다(만들어도 로그인되지는 않음)', async () => {
    const { s } = mk();
    expect(await s.lookup('Admin@Church.org')).toEqual({ state: 'noPassword', isDefaultAdmin: true });
    await s.createPassword({ email: 'Admin@Church.org', password: PW });
    expect(await s.list()).toMatchObject([{ email: ADMIN, role: 'admin', hasPassword: true, isDefaultAdmin: true }]);
    expect(await s.lookup(ADMIN)).toMatchObject({ state: 'active' });
    expect(await s.login({ email: ADMIN, password: PW })).toMatchObject({ email: ADMIN, role: 'admin' });
    expect(await s.rebuiltAt()).toBeNull(); // 처음 설치한 PC에는 흔적을 남기지 않음
  });

  it('동시에 비밀번호를 만들어도 관리자는 한 번만 생긴다', async () => {
    const { s } = mk();
    const r = await Promise.allSettled([s.createPassword({ email: ADMIN, password: PW }), s.createPassword({ email: ADMIN, password: PW })]);
    expect(r.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await s.list()).toHaveLength(1);
  });

  it('관리자가 없던 PC는 기본 관리자가 정해져 있어도 처음 비밀번호를 만든 사람이 관리자가 된다(다른 교회)', async () => {
    for (const def of [ADMIN, '']) {
      const s = open(dir(), def);
      expect(await s.lookup(B)).toEqual({ state: 'noPassword', isDefaultAdmin: false });
      await s.createPassword({ email: B, password: PW });
      expect(await s.login({ email: B, password: PW })).toMatchObject({ role: 'admin' });
      expect(await s.lookup(ADMIN)).toMatchObject({ state: 'unknown' }); // 이제 기본 관리자도 가입 신청을 거침
      expect(await s.list()).toMatchObject([{ email: B, isDefaultAdmin: false }]);
    }
  });
});

describe('예전 구글 계정', () => {
  it('이메일만 넣고 비밀번호를 만들면 승인 없이 예전 역할로 로그인되고, 구글 sub는 그대로다', async () => {
    const d = dir();
    const old = (email: string, role: Role, sub: string) => ({ sub, email, role, addedAt: '2026-01-01T00:00:00.000Z', disabled: false, pin: null });
    writeFileSync(join(d, 'users.json'), JSON.stringify({ version: 1, users: [old(ADMIN, 'admin', 'g-admin'), old(B, 'finance', 'g-fin')], log: [{ at: '2026-01-02T00:00:00.000Z', who: B, text: '로그인' }] }));
    const s = open(d);
    expect(await s.lookup(B)).toMatchObject({ state: 'noPassword' });
    await expect(s.login({ email: B, password: PW })).rejects.toThrow('먼저 비밀번호를 만드세요');
    await s.createPassword({ email: B, password: PW });
    await expect(s.createPassword({ email: B, password: PW })).rejects.toThrow('이미 비밀번호가 있습니다');
    expect(await s.login({ email: B, password: PW })).toEqual({ sub: 'g-fin', email: B, role: 'finance' });
    await s.createPassword({ email: ADMIN, password: PW });
    expect((await s.log())[0]).toMatchObject({ text: '로그인' }); // 예전 기록도 이어짐
  });

  it('비밀번호가 없는 예전 기본 관리자도 다른 관리자가 비밀번호를 만든 뒤에는 이메일 본인 확인을 해야 만든다', async () => {
    const d = dir();
    const old = (email: string, sub: string) => ({ sub, email, role: 'admin', addedAt: '2026-01-01T00:00:00.000Z', disabled: false, pin: null });
    writeFileSync(join(d, 'users.json'), JSON.stringify({ version: 1, users: [old(ADMIN, 'g-admin'), old(B, 'g-b')] }));
    const s = open(d);
    await s.createPassword({ email: B, password: PW }); // 아직 아무 관리자도 비밀번호가 없어 확인 없이
    expect(await s.lookup(ADMIN)).toMatchObject({ state: 'noPassword', isDefaultAdmin: true, emailCheck: true });
    await expect(s.createPassword({ email: ADMIN, password: PW })).rejects.toThrow('이메일 본인 확인을 먼저');
    await s.createPassword({ email: ADMIN, password: PW, emailVerified: true });
    expect(await s.login({ email: ADMIN, password: PW })).toMatchObject({ role: 'admin' });
  });

  it('비밀번호가 있는 관리자가 생긴 뒤에는 남은 예전 계정도 이메일 본인 확인을 해야 만든다', async () => {
    const d = dir();
    const old = (email: string, role: Role, sub: string) => ({ sub, email, role, addedAt: '2026-01-01T00:00:00.000Z', disabled: false, pin: null });
    writeFileSync(join(d, 'users.json'), JSON.stringify({ version: 1, users: [old(ADMIN, 'admin', 'g-admin'), old(B, 'finance', 'g-fin')] }));
    const s = open(d);
    await s.createPassword({ email: ADMIN, password: PW }); // 아직 비밀번호가 있는 관리자가 없어 확인 없이
    expect(await s.lookup(B)).toMatchObject({ state: 'noPassword', emailCheck: true });
    await expect(s.createPassword({ email: B, password: PW })).rejects.toThrow('이메일 본인 확인을 먼저');
    await s.createPassword({ email: B, password: PW, emailVerified: true });
    expect(await s.login({ email: B, password: PW })).toEqual({ sub: 'g-fin', email: B, role: 'finance' });
  });
});

describe('가입 신청과 승인', () => {
  it('승인 전에는 로그인할 수 없고, 승인하면 받은 역할로 로그인된다', async () => {
    const { s } = await withAdmin();
    await s.signUp({ email: 'Fin@Church.org', password: PW });
    expect(await s.lookup(B)).toMatchObject({ state: 'pending' });
    await expect(s.login({ email: B, password: PW })).rejects.toThrow('승인을 기다리는');
    await expect(s.signUp({ email: B, password: PW })).rejects.toThrow('이미 등록된');
    await expect(s.setRole(B, 'admin', ADMIN)).rejects.toThrow('[승인]');
    expect(await s.current('nobody')).toBeNull();
    await s.approve(B, 'viewer', ADMIN);
    expect(await s.login({ email: B, password: PW })).toMatchObject({ email: B, role: 'viewer' });
  });

  it('거절된 사람은 다시 신청할 수 있다', async () => {
    const { s } = await withAdmin();
    await s.signUp({ email: B, password: PW });
    await s.remove(B, ADMIN);
    expect(await s.lookup(B)).toMatchObject({ state: 'unknown' });
    await s.signUp({ email: B, password: PW });
    expect(await s.lookup(B)).toMatchObject({ state: 'pending' });
  });

  it('형식·비밀번호 규칙을 검사하고, 승인 대기는 10건까지다', async () => {
    const { s } = await withAdmin();
    await expect(s.signUp({ email: 'not-mail', password: PW })).rejects.toThrow('이메일 형식');
    await expect(s.signUp({ email: B, password: 'short' })).rejects.toThrow('8자 이상');
    for (let i = 0; i < 10; i++) await s.signUp({ email: `p${i}@church.org`, password: PW });
    await expect(s.signUp({ email: 'p10@church.org', password: PW })).rejects.toThrow('10건');
  }, 20000);

  it('계정은 최대 10명이다', async () => {
    const { s } = await withAdmin();
    for (let i = 0; i < 9; i++) {
      await s.signUp({ email: `u${i}@church.org`, password: PW });
      await s.approve(`u${i}@church.org`, 'viewer', ADMIN);
    }
    await expect(s.signUp({ email: 'u9@church.org', password: PW })).rejects.toThrow('최대 10명');
    await s.remove('u8@church.org', ADMIN);
    await s.signUp({ email: 'u9@church.org', password: PW });
    await s.signUp({ email: 'u10@church.org', password: PW });
    await s.approve('u9@church.org', 'viewer', ADMIN);
    await expect(s.approve('u10@church.org', 'viewer', ADMIN)).rejects.toThrow('최대 10명'); // 신청은 받아도 승인은 10명까지
  }, 20000);
});

describe('비밀번호 확인과 막기', () => {
  it('5번 틀리면 5분 동안 맞는 비밀번호도 막고, 5분이 지나면 다시 된다', async () => {
    const { s } = await withAdmin();
    for (let left = 4; left >= 1; left--) await expect(s.login({ email: ADMIN, password: 'Wrong-pw1' })).rejects.toThrow(`남은 시도 ${left}회`);
    await expect(s.login({ email: ADMIN, password: 'Wrong-pw1' })).rejects.toMatchObject({ waitSeconds: 300 });
    await expect(s.login({ email: ADMIN, password: PW })).rejects.toThrow('5분 뒤에');
    expect((await s.lookup(ADMIN)).waitSeconds).toBe(300);
    clock.t += 5 * 60 * 1000;
    try {
      expect(await s.login({ email: ADMIN, password: PW })).toMatchObject({ role: 'admin' });
    } finally {
      clock.t -= 5 * 60 * 1000;
    }
  }, 20000);

  it('등록되지 않은 이메일은 기록하지 않고, 사용 중지된 계정은 거절을 기록한다', async () => {
    const { s } = await withAdmin();
    await addUser(s, B);
    await s.setDisabled(B, true, ADMIN);
    await expect(s.login({ email: 'who@x.org', password: PW })).rejects.toThrow('등록되지 않은 이메일');
    await expect(s.login({ email: B, password: PW })).rejects.toThrow('사용이 중지된');
    const who = (await s.log()).map((l) => l.who);
    expect(who).not.toContain('who@x.org');
    expect((await s.log()).at(-1)).toMatchObject({ who: B, text: '로그인 거절(사용 중지된 계정)', kind: 'login' });
  });

  it('아주 긴 비밀번호는 해시하지 않고 틀린 시도로 센다', async () => {
    const { s, me } = await withAdmin();
    await expect(s.login({ email: ADMIN, password: 'A1!' + 'x'.repeat(100000) })).rejects.toThrow('남은 시도 4회');
    await expect(s.verifyPassword(me.sub, 'x'.repeat(300))).rejects.toThrow('남은 시도 3회');
    await s.login({ email: ADMIN, password: PW }); // 맞는 비밀번호는 그대로 된다
  });

  it('비밀번호 바꾸기는 현재 비밀번호를 확인하고, 바꾼 뒤에는 새 비밀번호만 된다', async () => {
    const { s, me } = await withAdmin();
    await expect(s.changePassword(me.sub, 'Wrong-pw1', PW2)).rejects.toThrow('현재 비밀번호');
    await expect(s.changePassword(me.sub, PW, 'weak')).rejects.toThrow('8자 이상');
    await s.changePassword(me.sub, PW, PW2);
    await expect(s.login({ email: ADMIN, password: PW })).rejects.toThrow('맞지 않습니다');
    await s.login({ email: ADMIN, password: PW2 });
  });

  it('잠금 풀기 비밀번호는 로그인한 계정만 확인하고, 지워진 계정은 gone으로 알린다', async () => {
    const { s, me } = await withAdmin();
    const b = await addUser(s, B);
    await s.verifyPassword(me.sub, PW);
    await expect(s.verifyPassword(me.sub, PW2)).rejects.toThrow('맞지 않습니다');
    await s.remove(B, ADMIN);
    await expect(s.verifyPassword(b.sub, PW)).rejects.toMatchObject({ gone: true });
  });
});

describe('관리자 규칙', () => {
  it('관리자는 기본 관리자를 포함해 3명까지다(승인·승격 모두)', async () => {
    const { s } = await withAdmin();
    await addUser(s, B, 'admin');
    await addUser(s, C, 'viewer');
    await s.setRole(C, 'admin', ADMIN);
    await s.signUp({ email: 'd@church.org', password: PW });
    await expect(s.approve('d@church.org', 'admin', ADMIN)).rejects.toThrow('최대 3명');
    await s.approve('d@church.org', 'viewer', ADMIN);
    await expect(s.setRole('d@church.org', 'admin', ADMIN)).rejects.toThrow('최대 3명');
  });

  it('다른 관리자는 기본 관리자의 역할·삭제·중지·초기화를 할 수 없다', async () => {
    const { s } = await withAdmin();
    await addUser(s, B, 'admin');
    await expect(s.setRole(ADMIN, 'viewer', B)).rejects.toThrow('기본 관리자는 [관리] 역할로만');
    await expect(s.remove(ADMIN, B)).rejects.toThrow('기본 관리자는 지울 수 없습니다');
    await expect(s.setDisabled(ADMIN, true, B)).rejects.toThrow('기본 관리자는 사용 중지할 수 없습니다');
    await expect(s.resetPassword(ADMIN, B)).rejects.toThrow('기본 관리자의 비밀번호');
  });

  it('관리자끼리 비밀번호를 초기화하면 그 사람은 이메일 본인 확인 뒤 새로 만든다(자기 자신은 안 됨)', async () => {
    const { s } = await withAdmin();
    await addUser(s, B, 'admin');
    const c = await addUser(s, C, 'admin');
    await s.setPin(c.sub, '123456');
    await expect(s.resetPassword(B, B)).rejects.toThrow('[비밀번호 바꾸기]');
    await s.resetPassword(C, B);
    expect(await s.verifyPin(c.sub, '123456')).toEqual({ ok: false, noPin: true }); // 초기화하면 PIN도 지움
    expect(await s.lookup(C)).toEqual({ state: 'noPassword', isDefaultAdmin: false, emailCheck: true });
    await expect(s.login({ email: C, password: PW })).rejects.toThrow('먼저 비밀번호를 만드세요');
    await expect(s.createPassword({ email: C, password: PW2 })).rejects.toThrow('이메일 본인 확인을 먼저'); // 이메일만 아는 사람은 못 만듦
    await s.createPassword({ email: C, password: PW2, emailVerified: true });
    await expect(s.createPassword({ email: C, password: PW, emailVerified: true })).rejects.toThrow('이미 비밀번호가 있습니다');
    expect(await s.login({ email: C, password: PW2 })).toMatchObject({ role: 'admin' });
  });

  it('마지막 활성 관리자는 내리거나 중지·삭제할 수 없고, 자기 자신은 중지·삭제할 수 없다', async () => {
    const s = open(dir(), ''); // 기본 관리자가 없는 PC
    await s.createPassword({ email: B, password: PW });
    await expect(s.setRole(B, 'viewer', B)).rejects.toThrow('마지막 관리자');
    await expect(s.setDisabled(B, true, B)).rejects.toThrow('자기 자신');
    await expect(s.remove(B, B)).rejects.toThrow('자기 자신');
    await s.signUp({ email: C, password: PW });
    await s.approve(C, 'admin', B);
    await s.setDisabled(C, true, B);
    await expect(s.setRole(B, 'viewer', C)).rejects.toThrow('마지막 관리자'); // 중지된 관리자는 세지 않음
  });

  it('current는 역할 변경·사용 중지를 바로 보여 주고, 사용 중지되면 PIN도 확인되지 않는다', async () => {
    const { s } = await withAdmin();
    const b = await addUser(s, B);
    expect(await s.current(b.sub)).toEqual({ email: B, role: 'finance', disabled: false, isDefaultAdmin: false });
    await s.setPin(b.sub, '123456');
    await s.setRole(B, 'viewer', ADMIN);
    await s.setDisabled(B, true, ADMIN);
    expect(await s.current(b.sub)).toMatchObject({ role: 'viewer', disabled: true });
    expect(await s.verifyPin(b.sub, '123456')).toEqual({ ok: false, disabled: true });
  });
});

describe('예전 목록에 기본 관리자가 없거나 낮은 역할일 때', () => {
  const legacy = (users: { email: string; role: Role }[]) => {
    const d = dir();
    writeFileSync(join(d, 'users.json'), JSON.stringify({ version: 1, users: users.map((u, i) => ({ sub: `g-${i}`, addedAt: '2026-01-01T00:00:00.000Z', disabled: false, pin: null, ...u })) }));
    return open(d);
  };

  it('가입 신청한 기본 관리자는 관리 역할로만 승인된다', async () => {
    const s = legacy([{ email: B, role: 'admin' }]);
    await s.createPassword({ email: B, password: PW });
    expect(await s.lookup(ADMIN)).toMatchObject({ state: 'unknown', isDefaultAdmin: true });
    await s.signUp({ email: ADMIN, password: PW });
    await expect(s.approve(ADMIN, 'viewer', B)).rejects.toThrow('[관리] 역할로 승인');
    await s.approve(ADMIN, 'admin', B);
    expect(await s.login({ email: ADMIN, password: PW })).toMatchObject({ role: 'admin' });
  });

  it('낮은 역할로 들어 있던 기본 관리자는 관리로 올릴 수 있지만, 다시 내릴 수는 없다', async () => {
    const s = legacy([{ email: B, role: 'admin' }, { email: ADMIN, role: 'viewer' }]);
    await expect(s.setRole(ADMIN, 'finance', B)).rejects.toThrow('[관리] 역할로만'); // 관리 말고 다른 역할로 올리기도 안 됨
    await s.setRole(ADMIN, 'admin', B);
    expect((await s.list()).find((u) => u.email === ADMIN)?.role).toBe('admin');
    await expect(s.setRole(ADMIN, 'viewer', B)).rejects.toThrow('[관리] 역할로만');
  });
});

describe('비밀번호 재설정(이메일 본인 확인)', () => {
  it('기본 관리자든 추가 사용자든 본인 확인을 마치면 재설정하고, 확인 없이는 안 된다', async () => {
    const { s } = await withAdmin();
    await addUser(s, B, 'viewer');
    for (const email of [ADMIN, B]) {
      await expect(s.recover({ email, password: PW2 })).rejects.toThrow('이메일 본인 확인을 먼저');
      await s.recover({ email, password: PW2, emailVerified: true });
      await expect(s.login({ email, password: PW })).rejects.toThrow('맞지 않습니다');
      expect(await s.login({ email, password: PW2 })).toMatchObject({ email });
    }
    expect((await s.log()).map((x) => [x.who, x.text])).toContainEqual([B, '이메일 본인 확인으로 비밀번호 재설정']);
  });

  it('본인 확인 목록이 없는 PC에서는 관리자가 초기화한 계정만 24시간 안에 본인 확인 없이 만든다', async () => {
    let ready = false;
    const d = dir();
    const s = boot(d, ADMIN, async () => ready).s;
    await s.createPassword({ email: ADMIN, password: PW });
    await addUser(s, B, 'finance');
    await s.resetPassword(B, ADMIN);
    expect(await s.lookup(B)).toEqual({ state: 'noPassword', isDefaultAdmin: false });
    await s.createPassword({ email: B, password: PW2 });
    expect(await s.login({ email: B, password: PW2 })).toMatchObject({ role: 'finance' });
    await expect(s.recover({ email: B, password: PW })).rejects.toThrow('이메일 본인 확인을 먼저'); // 스스로 재설정은 그대로 확인 필요
    await s.resetPassword(B, ADMIN);
    clock.t += 24 * 60 * 60 * 1000; // 초기화한 뒤 24시간이 지나면 다시 확인을 요구(관리자가 다시 초기화하면 또 24시간)
    await expect(s.createPassword({ email: B, password: PW })).rejects.toThrow('이메일 본인 확인을 먼저');
    ready = true; // 목록을 설정한 PC는 초기화한 계정도 확인을 받음
    await s.resetPassword(B, ADMIN);
    await expect(s.createPassword({ email: B, password: PW })).rejects.toThrow('이메일 본인 확인을 먼저');
    const broken = boot(d, ADMIN, async () => Promise.reject(new Error('토큰 파일을 풀 수 없음'))).s; // 알 수 없으면 확인을 요구
    expect(await broken.lookup(B)).toMatchObject({ emailCheck: true });
  });

  it('5번 틀려 막힌 계정도 재설정하면 바로 로그인되고, 승인 대기·사용 중지·없는 계정은 안 된다', async () => {
    const { s } = await withAdmin();
    await addUser(s, B);
    for (let i = 0; i < 5; i++) await s.login({ email: B, password: PW2 }).catch(() => undefined);
    await s.recover({ email: B, password: PW2, emailVerified: true });
    expect(await s.login({ email: B, password: PW2 })).toMatchObject({ email: B });
    await s.setDisabled(B, true, ADMIN);
    await expect(s.recover({ email: B, password: PW, emailVerified: true })).rejects.toThrow('사용이 중지된');
    await s.signUp({ email: C, password: PW });
    await expect(s.recover({ email: C, password: PW2, emailVerified: true })).rejects.toThrow('승인을 기다리는');
    await expect(s.recover({ email: 'nobody@church.org', password: PW2, emailVerified: true })).rejects.toThrow('등록되지 않은');
  }, 20000);
});

describe('PIN(자동 잠금 해제)', () => {
  it('6자리 숫자만 허용하고, 해시만 저장한다(PIN 값은 파일에 없음)', async () => {
    const { s, d, me } = await withAdmin();
    await expect(s.setPin(me.sub, '12345')).rejects.toThrow('숫자 6자리');
    await s.setPin(me.sub, '482913');
    const raw = readFileSync(join(d, 'users.bin'), 'utf8');
    expect(raw).not.toContain('482913');
    expect(raw).not.toContain(PW);
    expect((await s.list())[0].hasPin).toBe(true);
  });

  it('맞으면 통과, 틀리면 남은 횟수, 5번 틀리면 PIN을 지운다', async () => {
    const { s, me } = await withAdmin();
    await s.setPin(me.sub, '111111');
    expect(await s.verifyPin(me.sub, '000000')).toEqual({ ok: false, left: 4 });
    expect(await s.verifyPin(me.sub, '111111')).toEqual({ ok: true });
    for (let i = 0; i < 4; i++) await s.verifyPin(me.sub, '000000');
    expect(await s.verifyPin(me.sub, '000000')).toEqual({ ok: false, locked: true });
    expect(await s.verifyPin(me.sub, '111111')).toEqual({ ok: false, noPin: true });
  });
});

describe('계정 기록', () => {
  it('가입·승인·비밀번호·권한 변경을 구분과 함께 남기고, 비밀번호는 적지 않는다', async () => {
    const { s } = await withAdmin();
    await addUser(s, B);
    await s.resetPassword(B, ADMIN);
    await s.setRole(B, 'viewer', ADMIN);
    const log = await s.log();
    expect(log.map((l) => [l.kind, l.who, l.text])).toEqual([
      ['password', ADMIN, '비밀번호 만듦(처음 관리자로 등록)'],
      ['login', ADMIN, '로그인'],
      ['signup', B, '가입 신청'],
      ['signup', ADMIN, `${B} 가입 승인(재정담당)`],
      ['login', B, '로그인'],
      ['password', ADMIN, `${B} 비밀번호 초기화`],
      ['role', ADMIN, `${B} 역할 변경(재정담당 → 열람)`],
    ]);
    expect(JSON.stringify(log)).not.toContain(PW);
  });

  it('기록은 최근 2,000건만 남는다', async () => {
    const d = dir();
    const log = Array.from({ length: 2000 }, (_, i) => ({ at: '2026-01-01T00:00:00.000Z', who: ADMIN, text: `옛 기록 ${i}`, kind: 'other' }));
    writeFileSync(join(d, 'users.bin'), ENC + JSON.stringify({ version: 2, users: [], log }));
    const s = open(d);
    await s.createPassword({ email: B, password: PW }); // 관리자가 없는 목록이라 처음 만든 사람이 관리자
    const after = await s.log();
    expect(after).toHaveLength(2000);
    expect(after[0].text).toBe('옛 기록 1');
    expect(after.at(-1)?.text).toBe('비밀번호 만듦(처음 관리자로 등록)');
  });

  it('거절 기록을 쓰지 못해도 원래의 거절 사유가 그대로 나온다', async () => {
    const { s, d } = await withAdmin();
    await addUser(s, B);
    await s.setDisabled(B, true, ADMIN);
    mkdirSync(join(d, 'users.bin.tmp')); // 임시 파일을 만들 수 없게 해 쓰기를 실패시킴
    await expect(s.login({ email: B, password: PW })).rejects.toThrow('사용이 중지된');
  });
});

describe('계정 목록 변조 막기', () => {
  const plain = (users: object[]) => JSON.stringify({ version: 1, users });
  const intruder = { sub: 'x', email: B, role: 'admin', addedAt: '2026-01-01', disabled: false, pin: null };

  it('잠근 목록을 메모장으로 고치면 풀리지 않아 거절하고, 파일을 덮어쓰지 않는다', async () => {
    const { s, d } = await withAdmin();
    writeFileSync(join(d, 'users.bin'), plain([intruder]));
    await expect(open(d).lookup(B)).rejects.toThrow('계정 목록 파일을 읽을 수 없습니다');
    await expect(s.login({ email: ADMIN, password: PW })).rejects.toThrow('계정 목록 파일을 읽을 수 없습니다');
    expect(readFileSync(join(d, 'users.bin'), 'utf8')).toBe(plain([intruder]));
  });

  it('잠근 목록을 지우고 평문 목록을 넣어도 받지 않는다', async () => {
    const { d } = await withAdmin();
    rmSync(join(d, 'users.bin'));
    writeFileSync(join(d, 'users.json'), plain([intruder]));
    await expect(open(d).lookup(B)).rejects.toThrow('계정 목록 파일을 읽을 수 없습니다');
  });

  it('잠근 목록 옆에 평문 목록을 두면 잠근 목록을 쓰고 평문은 지운다', async () => {
    const { d } = await withAdmin();
    writeFileSync(join(d, 'users.json'), plain([intruder]));
    expect(await open(d).lookup(B)).toMatchObject({ state: 'unknown' });
    expect(existsSync(join(d, 'users.json'))).toBe(false);
  });

  it('목록을 지우면 기본 관리자만 이메일 본인 확인 뒤 다시 관리자가 되고, 흔적을 남긴다', async () => {
    const { s, d } = await withAdmin();
    await addUser(s, C, 'admin');
    await addUser(s, B, 'finance');
    rmSync(join(d, 'users.bin'));
    const s2 = open(d);
    expect(await s2.lookup(ADMIN)).toEqual({ state: 'noPassword', isDefaultAdmin: true, emailCheck: true });
    expect(await s2.lookup(C)).toMatchObject({ state: 'unknown' }); // 다른 관리자는 이메일만으로 못 들어옴
    await expect(s2.createPassword({ email: C, password: PW, emailVerified: true })).rejects.toThrow('이 PC의 관리자가 먼저');
    await expect(s2.createPassword({ email: ADMIN, password: PW })).rejects.toThrow('이메일 본인 확인을 먼저');
    await s2.signUp({ email: B, password: PW }); // 그 사이 가입 신청이 들어와도 앵커는 지워지지 않음
    await s2.createPassword({ email: ADMIN, password: PW, emailVerified: true });
    expect(await s2.login({ email: ADMIN, password: PW })).toMatchObject({ role: 'admin' });
    expect(await s2.rebuiltAt()).not.toBeNull();
    await s2.ackRebuilt(ADMIN);
    expect(await s2.rebuiltAt()).toBeNull();
  });

  it('기본 관리자가 없는 교회의 PC는 목록을 지우면 그 PC의 관리자만 이메일 본인 확인 뒤 다시 관리자가 된다(기본 관리자는 못 함)', async () => {
    const d = dir();
    const s = open(d);
    await s.createPassword({ email: B, password: PW });
    rmSync(join(d, 'users.bin'));
    const s2 = open(d);
    expect(await s2.lookup(ADMIN)).toMatchObject({ state: 'unknown' });
    await expect(s2.createPassword({ email: ADMIN, password: PW, emailVerified: true })).rejects.toThrow('이 PC의 관리자가 먼저');
    expect(await s2.lookup(B)).toEqual({ state: 'noPassword', isDefaultAdmin: false, emailCheck: true });
    await s2.createPassword({ email: B, password: PW, emailVerified: true });
    expect(await s2.login({ email: B, password: PW })).toMatchObject({ role: 'admin' });
  });

  it('기본 관리자가 정해지지 않은 PC는 데이터 열쇠에 적힌 관리자만 이메일 본인 확인 뒤 다시 관리자가 된다(사용 중지된 관리자는 빠짐)', async () => {
    const d = dir();
    const s = open(d, '');
    await s.createPassword({ email: ADMIN, password: PW });
    for (const e of [B, C]) {
      await s.signUp({ email: e, password: PW });
      await s.approve(e, 'admin', ADMIN);
    }
    await s.setDisabled(C, true, ADMIN);
    rmSync(join(d, 'users.bin'));
    const s2 = open(d, '');
    await expect(s2.createPassword({ email: C, password: PW, emailVerified: true })).rejects.toThrow('이 PC의 관리자가 먼저');
    await expect(s2.createPassword({ email: B, password: PW })).rejects.toThrow('이메일 본인 확인을 먼저');
    await s2.createPassword({ email: B, password: PW, emailVerified: true });
    expect(await s2.login({ email: B, password: PW })).toMatchObject({ role: 'admin' });
  });

  it('앱이 켜진 채 열쇠 파일과 목록을 함께 지워도 메모리의 앵커로 거절한다', async () => {
    const d = dir();
    const s = open(d, '');
    await s.createPassword({ email: ADMIN, password: PW });
    rmSync(join(d, 'data-key.bin'));
    rmSync(join(d, 'users.bin'));
    await expect(s.createPassword({ email: B, password: PW })).rejects.toThrow('이 PC의 관리자가 먼저');
  });

  it('열쇠를 새로 만든 직후 비어 있는 앵커는 다음 읽기에서 채워진다', async () => {
    const { d, me } = await withAdmin();
    writeFileSync(join(d, 'data-key.bin'), 'other-windows'); // 열쇠를 풀 수 없음(목록은 풀림)
    const { s, keys } = boot(d);
    await s.list();
    await keys.replaceUnreadable(); // 관리자가 "새로 시작": 앵커가 빈 새 열쇠
    expect(await keys.getAnchor()).toMatchObject({ admins: [], sealed: false });
    await s.current(me.sub);
    expect(await keys.getAnchor()).toMatchObject({ state: 'ok', sealed: true, admins: [{ sub: me.sub, email: ADMIN }] });
  });

  it('데이터 열쇠까지 풀리지 않으면(Windows가 바뀜) 새 PC처럼 기본 관리자부터 시작한다', async () => {
    const { d } = await withAdmin();
    writeFileSync(join(d, 'data-key.bin'), 'other-windows');
    writeFileSync(join(d, 'users.bin'), 'other-windows');
    const s = open(d);
    expect(await s.lookup(ADMIN)).toMatchObject({ state: 'noPassword' });
    await s.createPassword({ email: ADMIN, password: PW });
    expect(await s.login({ email: ADMIN, password: PW })).toMatchObject({ role: 'admin' });
  });
});
