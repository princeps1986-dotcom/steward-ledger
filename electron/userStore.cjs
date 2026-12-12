// 계정·역할 목록(%APPDATA%\StewardLedger\users.bin, IndexedDB 밖·백업 제외)과 이메일 + 비밀번호 로그인, 자동 잠금 해제용 PIN.
// 규칙(docs/plans/자체-로그인-계획.md): 아이디는 이메일, 비밀번호는 scrypt 해시만 저장. 새 사람은 [가입하기] → 관리자가 승인하며 역할을 줌.
// 비밀번호가 없는 계정(예전 구글 계정·관리자가 초기화한 계정)은 관리자에게 받은 초기화 코드와 함께 비밀번호를 만든 뒤 다시 로그인합니다
// (코드가 없으면 이메일만 아는 다른 사람이 먼저 만들어 그 역할로 들어올 수 있으므로). 기본 관리자는 복구 코드를 씁니다.
// 승인된 계정이 하나도 없으면 기본 관리자(defaultAdmin, electron/authConfig.cjs)만 비밀번호를 만들어 관리자가 되고 복구 코드를 받습니다.
// 최대 10명(승인된 계정), 관리자 1~3명(마지막 관리자는 내리거나 중지할 수 없음), 기본 관리자는 다른 관리자가 바꾸거나 지울 수 없음.
// 목록은 Windows 보안 저장소(DPAPI)로 잠가 두므로 메모장으로 고치면 풀리지 않아 거절됩니다. 지우면 데이터 열쇠 파일에 적어 둔
// 관리자(앵커, electron/dataKey.cjs)와 기본 관리자만 다시 관리자가 됩니다. 예전 평문 users.json은 한 번 옮긴 뒤 지우고, 그 뒤로 들어온 평문은 거절합니다.
// 한계: 같은 Windows 계정에서 DPAPI를 푸는 프로그램을 짜면 고칠 수 있습니다(헌금 데이터 암호화와 같은 수준).
// 잠그기·풀기(seal·open)와 앵커(anchor)를 받아 쓰므로 Electron 없이 시험할 수 있습니다(src/services/userStore.test.ts).
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { writeKeyFile } = require('./pcKey.cjs');

const scrypt = promisify(crypto.scrypt);
const ROLES = ['admin', 'finance', 'viewer'];
const ROLE_KO = { admin: '관리', finance: '재정담당', viewer: '열람' }; // 화면의 ROLE_LABEL(src/services/auth/roles.ts)과 같게
const MAX_USERS = 10;
const MAX_ADMINS = 3;
const MAX_PENDING = 10;
const PIN_MAX_FAILS = 5;
const PW_MAX_FAILS = 5;
const PW_WAIT_MS = 5 * 60 * 1000;
const MAX_LOG = 2000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PIN_RE = /^\d{6}$/;
const CORRUPT = '계정 목록 파일을 읽을 수 없습니다. 이 PC의 소유자가 파일(users.bin)을 확인하세요.';
// 복구 코드: 헷갈리는 0·O·1·I·L을 뺀 대문자·숫자 16자(4자씩 끊어 보여 줌)
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** 비밀번호 규칙(화면의 src/services/auth/password.ts와 같은 규칙): 8~64자, 영문자·숫자·특수문자 각각 하나 이상, 한글·빈칸 없음 */
function passwordProblem(pw) {
  const s = String(pw ?? '');
  if (!/^[\x21-\x7e]*$/.test(s)) return '비밀번호에는 영문자·숫자·특수문자만 쓸 수 있습니다(한글·빈칸 안 됨).';
  if (s.length < 8 || s.length > 64) return '비밀번호는 8자 이상 64자 이하여야 합니다.';
  if (!/[A-Za-z]/.test(s) || !/\d/.test(s) || !/[^A-Za-z0-9]/.test(s)) return '비밀번호에는 영문자·숫자·특수문자가 모두 들어가야 합니다.';
  return null;
}

const fail = (msg, extra) => {
  throw Object.assign(new Error(msg), extra);
};

async function hashSecret(text) {
  const salt = crypto.randomBytes(16);
  return { salt: salt.toString('base64'), hash: (await scrypt(String(text), salt, 32)).toString('base64') };
}
// 비밀번호(최대 64자)·PIN·복구 코드보다 훨씬 긴 값은 해시하지 않고 틀린 것으로 봅니다(아주 긴 문자열로 main을 붙잡지 못하게).
const MAX_SECRET = 256;
async function matches(text, h) {
  if (!h) return false;
  if (String(text).length > MAX_SECRET) return false;
  const hash = await scrypt(String(text), Buffer.from(h.salt, 'base64'), 32);
  return crypto.timingSafeEqual(hash, Buffer.from(h.hash, 'base64'));
}
const newCode = () => {
  const raw = Array.from({ length: 16 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
  return raw.match(/.{4}/g).join('-');
};
const codeOf = (text) => String(text ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * seal(text) → Buffer: 잠그기 · open(buf) → text: 풀기(못 풀면 throw)
 * anchor: { get() → { state: 'none'|'lost'|'ok', admins, sealed }, set({ admins, sealed }) } (electron/dataKey.cjs의 getAnchor·setAnchor)
 * defaultAdmin: 기본 관리자 이메일(비어 있으면 승인된 계정이 없을 때 앵커의 관리자, 앵커도 없으면 처음 비밀번호를 만든 사람이 관리자)
 */
function createUserStore({ dir, now = Date.now, seal, open, anchor, defaultAdmin = '' }) {
  const file = path.join(dir, 'users.bin');
  const legacyFile = path.join(dir, 'users.json'); // 예전 평문 목록(옮긴 뒤 지움)
  const defaultMail = String(defaultAdmin ?? '').trim().toLowerCase();
  // 읽고 고쳐 쓰는 동작을 한 줄로 세워, 동시에 불려도 서로의 변경을 덮어쓰지 않게 합니다.
  let chain = Promise.resolve();
  const exclusive = (fn) => {
    const run = chain.then(fn);
    chain = run.catch(() => undefined);
    return run;
  };
  let curLog = [];
  // 데이터가 이미 있는 PC에서 계정 목록을 새로 만든 시각(관리자가 확인하면 지움). 누가 users.bin을 지워 관리자가 된 흔적을 남깁니다.
  let curRebuilt = null;
  let curRecovery = null; // 기본 관리자 복구 코드의 해시(데이터 열쇠 파일의 앵커에도 같이 적음)
  let rebuildGate = null; // 목록을 다시 만들 때 복구 코드 시도 횟수(메모리에만, 5번 틀리면 5분)
  const pinFails = new Map(); // sub → PIN 연속 실패 횟수(메모리에만: 앱을 다시 켜면 어차피 비밀번호 로그인부터)

  const readOrNull = (f) => fs.readFile(f).catch((err) => (err.code === 'ENOENT' ? null : Promise.reject(err)));
  const empty = () => {
    curLog = [];
    curRebuilt = null;
    curRecovery = null;
    return [];
  };
  /** 풀린 내용 → 목록. 깨진 내용을 빈 목록으로 보면 아무나 관리자가 되므로 오류로 알립니다. */
  function parse(text) {
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return fail(CORRUPT);
    }
    if (!data || !Array.isArray(data.users)) fail(CORRUPT);
    curLog = Array.isArray(data.log) ? data.log : [];
    curRebuilt = typeof data.rebuiltAt === 'string' ? data.rebuiltAt : null;
    curRecovery = data.recovery && typeof data.recovery.hash === 'string' ? data.recovery : null;
    return data.users;
  }

  /** 계정 목록이 없을 때만 빈 목록입니다. */
  async function read() {
    const locked = await readOrNull(file);
    if (locked) {
      let text;
      try {
        text = await open(locked);
      } catch {
        // 데이터 열쇠도 풀리지 않거나 없으면 Windows가 바뀐 것(새 PC와 같음). 열쇠는 풀리는데 목록만 안 풀리면 누가 파일을 바꾼 것입니다.
        if ((await anchor.get()).state !== 'ok') return empty();
        return fail(CORRUPT);
      }
      const users = parse(text);
      // 앵커를 지금 목록과 맞춥니다(같으면 쓰지 않음). 열쇠 파일이 없으면(none) 여기서 새 열쇠를 만들지 않습니다. 남은 평문은 지웁니다.
      const a = await anchor.get();
      if (a.state === 'ok') await syncAnchor(users, a);
      await fs.unlink(legacyFile).catch(() => undefined);
      return users;
    }
    const plain = await readOrNull(legacyFile);
    if (!plain) return empty();
    const a = await anchor.get();
    if (a.state === 'ok' && a.sealed) return fail(CORRUPT); // 잠가 둔 뒤에 들어온 평문 목록은 받지 않습니다.
    const users = parse(plain.toString('utf8'));
    if (a.state === 'lost') return users; // 열쇠를 못 푸는 동안은 옮기지 않고 그대로 읽습니다(열쇠를 새로 만든 뒤 옮김).
    // 처음 한 번 옮기기: 잠가 쓰기 → 앵커(sealed) → 평문 지우기. 중간에 멈추면 다음에 이어서 합니다.
    await save(users);
    await syncAnchor(users);
    await fs.unlink(legacyFile);
    return users;
  }

  const save = async (users) =>
    writeKeyFile(
      file,
      await seal(JSON.stringify({ version: 2, users, log: curLog, ...(curRebuilt ? { rebuiltAt: curRebuilt } : {}), ...(curRecovery ? { recovery: curRecovery } : {}) })),
    );
  const isActiveAdmin = (u) => u.role === 'admin' && !u.disabled && !u.pending;
  const adminsOf = (users) => users.filter(isActiveAdmin).map((u) => ({ sub: u.sub ?? null, email: u.email }));
  /** 데이터 열쇠 파일의 앵커를 지금 관리자와 맞춥니다(같으면 쓰지 않음). 열쇠를 못 풀면 건너뜁니다. */
  async function syncAnchor(users, a) {
    a ??= await anchor.get();
    if (a.state === 'lost') return;
    const admins = adminsOf(users);
    if (!admins.length) return; // 승인된 관리자가 없는 동안(처음 실행·목록을 다시 만드는 중)은 예전 앵커를 지우지 않습니다.
    const recovery = curRecovery ?? (a.state === 'ok' ? a.recovery ?? null : null);
    if (a.state === 'ok' && a.sealed && JSON.stringify(a.admins) === JSON.stringify(admins) && JSON.stringify(a.recovery ?? null) === JSON.stringify(recovery)) return;
    await anchor.set({ admins, sealed: true, recovery });
  }
  // 기록은 계정 목록과 한 파일에 둡니다(최근 2,000건). 이메일·역할·한 일만 적고 비밀번호·PIN·코드는 적지 않습니다.
  // note = [누가, 내용, 구분(login·signup·password·role·other)]. 목록을 먼저 쓰고 앵커를 나중에 씁니다.
  const write = async (users, ...notes) => {
    const at = new Date(now()).toISOString();
    curLog = [...curLog, ...notes.map(([who, text, kind = 'other']) => ({ at, who: mailOf(who), text, kind }))].slice(-MAX_LOG);
    await save(users);
    await syncAnchor(users);
  };
  const find = (users, email) => users.find((u) => u.email === email);
  const approved = (users) => users.filter((u) => !u.pending);
  const adminCount = (users) => users.filter((u) => u.role === 'admin' && !u.pending).length;
  const activeAdminCount = (users) => users.filter(isActiveAdmin).length;
  const newUser = (email, role, extra) => ({ sub: crypto.randomUUID(), email, role, addedAt: new Date(now()).toISOString(), disabled: false, pin: null, pw: null, ...extra });
  const mailOf = (email) => String(email ?? '').trim().toLowerCase();
  const need = (users, email) => find(users, mailOf(email)) ?? fail('등록되지 않은 이메일입니다.');
  const isDefault = (u) => !!defaultMail && u.email === defaultMail;
  // 비밀번호 만들기에 초기화 코드가 필요한 계정: 관리자가 초기화한 계정, 또는 코드를 줄 수 있는 다른 관리자(비밀번호 있음)가 이미 있는데 비밀번호가 없는 예전 계정
  // (기본 관리자도 같음: 이메일만 알면 관리자가 되고 복구 코드까지 받으므로). 아직 아무 관리자도 비밀번호를 만들지 않은 예전 목록은 코드 없이 만듭니다(코드를 줄 사람이 없음).
  const needsResetCode = (users, u) => !!u.resetCode || users.some((x) => x !== u && isActiveAdmin(x) && !!x.pw);
  const waitLeft = (u) => Math.max(0, Math.ceil((Date.parse(u.waitUntil ?? '') - now()) / 1000)) || 0;
  const waitError = (u) => {
    const s = waitLeft(u);
    fail(`비밀번호를 5번 틀려 잠시 막았습니다. ${Math.ceil(s / 60)}분 뒤에 다시 시도하세요.`, { waitSeconds: s });
  };

  /**
   * 승인된 계정이 하나도 없을 때(처음 실행·목록을 잃음) 비밀번호를 만들어 관리자가 될 수 있는 이메일. null이면 아무나(기본 관리자·앵커가 없을 때).
   * 앵커에 복구 코드 해시가 있으면(이 PC에서 기본 관리자가 이미 비밀번호를 만든 적이 있음) 기본 관리자만, 그것도 복구 코드를 넣어야(needCode) 다시 시작합니다.
   * users.bin만 지우고 기본 관리자 이메일로 관리자가 되는 것을 막습니다.
   */
  async function bootstrapEmails() {
    const a = await anchor.get();
    const needCode = !!defaultMail && a.state === 'ok' && !!a.recovery;
    if (needCode) return { a, emails: [defaultMail], needCode };
    const anchored = a.state === 'ok' && Array.isArray(a.admins) ? a.admins.map((x) => mailOf(x.email)).filter(Boolean) : [];
    if (defaultMail) return { a, emails: [defaultMail, ...anchored], needCode };
    return { a, emails: anchored.length ? anchored : null, needCode };
  }

  /** 비밀번호(또는 복구 코드)를 확인합니다. 틀리면 실패 횟수를 늘리고, 5번째면 5분 동안 막습니다. 맞으면 횟수를 지웁니다. */
  async function check(users, u, secret, hashOf, what) {
    if (waitLeft(u) > 0) waitError(u);
    if (await matches(secret, hashOf)) {
      if (u.fails || u.waitUntil) {
        u.fails = 0;
        u.waitUntil = null;
      }
      return;
    }
    const n = (u.fails ?? 0) + 1;
    if (n >= PW_MAX_FAILS) {
      u.fails = 0;
      u.waitUntil = new Date(now() + PW_WAIT_MS).toISOString();
      await write(users, [u.email, `${what} 5회 실패로 5분 대기`, 'login']);
      waitError(u);
    }
    u.fails = n;
    await write(users, [u.email, `${what} 틀림`, 'login']);
    fail(`${what}가 맞지 않습니다. (남은 시도 ${PW_MAX_FAILS - n}회)`);
  }

  return {
    /**
     * 로그인 화면에서 이메일을 넣었을 때의 상태.
     * unknown=등록 안 됨(가입하기) · pending=승인 대기 · noPassword=비밀번호 만들기 · active=비밀번호 입력 · disabled=사용 중지
     */
    lookup: (email) =>
      exclusive(async () => {
        const mail = mailOf(email);
        const users = await read();
        const isDefaultAdmin = !!defaultMail && mail === defaultMail;
        if (approved(users).length === 0) {
          const { emails, needCode } = await bootstrapEmails();
          if (!emails || emails.includes(mail)) return { state: 'noPassword', isDefaultAdmin, ...(needCode ? { needsCode: true } : {}) };
        }
        const u = find(users, mail);
        if (!u) return { state: 'unknown', isDefaultAdmin };
        if (u.pending) return { state: 'pending', isDefaultAdmin };
        if (u.disabled) return { state: 'disabled', isDefaultAdmin };
        if (!u.pw) return { state: 'noPassword', isDefaultAdmin, ...(needsResetCode(users, u) ? { resetCode: true } : {}) };
        return { state: 'active', isDefaultAdmin, waitSeconds: waitLeft(u) };
      }),

    /** [가입하기]: 승인 대기 계정을 만듭니다(관리자가 승인하며 역할을 줄 때까지 로그인할 수 없음). */
    signUp: ({ email, password }) =>
      exclusive(async () => {
        const mail = mailOf(email);
        if (!EMAIL_RE.test(mail)) fail('이메일 형식이 올바르지 않습니다.');
        const bad = passwordProblem(password);
        if (bad) fail(bad);
        const users = await read();
        if (find(users, mail)) fail('이미 등록된 이메일입니다. 로그인하세요.');
        if (approved(users).length === 0) {
          const { emails } = await bootstrapEmails();
          if (!emails || emails.includes(mail)) fail('처음 쓰는 PC입니다. 비밀번호를 만들어 관리자로 시작하세요.');
        }
        if (users.filter((u) => u.pending).length >= MAX_PENDING) fail(`승인을 기다리는 가입 신청이 ${MAX_PENDING}건이라 더 받을 수 없습니다. 관리자에게 문의하세요.`);
        if (approved(users).length >= MAX_USERS) fail(`계정이 최대 ${MAX_USERS}명이라 더 가입할 수 없습니다. 관리자에게 문의하세요.`);
        users.push(newUser(mail, 'viewer', { pending: true, pw: await hashSecret(password) }));
        await write(users, [mail, '가입 신청', 'signup']);
      }),

    /**
     * 비밀번호가 없는 계정의 비밀번호 만들기(예전 구글 계정·초기화된 계정, 승인 없이 바로 쓸 수 있음). 만들어도 로그인되지는 않습니다.
     * 기본 관리자가 아니면 관리자가 [비밀번호 초기화]로 준 초기화 코드(code)가 맞아야 합니다(한 번 쓰면 없어짐).
     * 승인된 계정이 없으면 기본 관리자(또는 앵커의 관리자)를 관리자로 만듭니다. 기본 관리자면 { recoveryCode }(한 번만 보여 줌)를 돌려줍니다.
     */
    createPassword: ({ email, password, code }) =>
      exclusive(async () => {
        const mail = mailOf(email);
        const bad = passwordProblem(password);
        if (bad) fail(bad);
        const users = await read();
        let u;
        let text = '비밀번호 만듦';
        if (approved(users).length === 0) {
          const { a, emails, needCode } = await bootstrapEmails();
          if (emails && !emails.includes(mail)) fail('계정 목록이 없습니다. 이 PC의 관리자가 먼저 비밀번호를 만들어야 합니다.');
          if (!EMAIL_RE.test(mail)) fail('이메일 형식이 올바르지 않습니다.');
          if (needCode) {
            rebuildGate ??= { email: mail, fails: 0, waitUntil: null };
            await check(users, rebuildGate, codeOf(code), a.recovery, '복구 코드');
            rebuildGate = null;
          }
          const old = find(users, mail);
          if (old) users.splice(users.indexOf(old), 1); // 같은 이메일의 가입 신청은 관리자 계정으로 바뀝니다.
          u = newUser(mail, 'admin');
          users.push(u);
          // 데이터 열쇠가 있으면(풀리지 않아도) 이 PC에서 이미 데이터를 쓴 적이 있습니다.
          if (a.state !== 'none') {
            curRebuilt = new Date(now()).toISOString();
            text = '비밀번호 만듦(계정 목록이 없어 관리자로 등록. 이 PC에는 이미 데이터가 있었음)';
          } else text = '비밀번호 만듦(처음 관리자로 등록)';
        } else {
          u = find(users, mail) ?? fail('등록되지 않은 이메일입니다. [가입하기]로 신청하세요.');
          if (u.pending) fail('관리자 승인을 기다리는 중입니다.');
          if (u.disabled) fail('사용이 중지된 계정입니다. 관리자에게 문의하세요.');
          if (u.pw) fail('이미 비밀번호가 있습니다. 로그인하세요.');
          if (needsResetCode(users, u)) {
            if (!u.resetCode) fail('초기화 코드가 없습니다. 관리자에게 [비밀번호 초기화]를 요청해 코드를 받으세요.');
            await check(users, u, codeOf(code), u.resetCode, '초기화 코드');
            u.resetCode = null;
          }
          u.sub ??= crypto.randomUUID(); // 한 번도 로그인하지 않은 예전 사전 등록 계정
        }
        u.pw = await hashSecret(password);
        u.fails = 0;
        u.waitUntil = null;
        // 기본 관리자가 여기 오는 것은 처음 시작·구글에서 넘어올 때, 그리고 비밀번호가 없던 기본 관리자가 다른 관리자에게 받은 초기화 코드로 만들 때뿐입니다(비밀번호가 있으면 초기화 불가). 그때마다 새 복구 코드를 줍니다.
        let recoveryCode;
        if (isDefault(u)) {
          recoveryCode = newCode();
          curRecovery = await hashSecret(codeOf(recoveryCode));
        }
        await write(users, [mail, text, 'password'], ...(recoveryCode ? [[mail, '복구 코드 만듦', 'password']] : []));
        return recoveryCode ? { recoveryCode } : {};
      }),

    /** 이메일 + 비밀번호 로그인 → { sub, email, role }. 5번 틀리면 5분 동안 막습니다(waitSeconds가 붙은 오류). */
    login: ({ email, password }) =>
      exclusive(async () => {
        const mail = mailOf(email);
        const users = await read();
        // 등록 안 된 이메일은 기록하지 않습니다(아무 이메일로 기록을 채우지 못하게).
        const u = find(users, mail) ?? fail('등록되지 않은 이메일입니다.');
        if (u.pending) fail('관리자 승인을 기다리는 중입니다.');
        if (u.disabled) {
          await write(users, [mail, '로그인 거절(사용 중지된 계정)', 'login']).catch(() => undefined);
          fail('사용이 중지된 계정입니다. 관리자에게 문의하세요.');
        }
        if (!u.pw) fail('비밀번호가 없습니다. 먼저 비밀번호를 만드세요.');
        await check(users, u, password, u.pw, '비밀번호');
        u.sub ??= crypto.randomUUID();
        await write(users, [mail, '로그인', 'login']);
        pinFails.delete(u.sub);
        return { sub: u.sub, email: u.email, role: u.role };
      }),

    /** 잠금 풀기용 비밀번호 확인(로그인한 계정만). 틀리면 로그인과 같이 횟수를 세고 막습니다. */
    verifyPassword: (sub, password) =>
      exclusive(async () => {
        const users = await read();
        const u = users.find((x) => x.sub === sub);
        if (!u || u.disabled || u.pending || !u.pw) fail('사용이 중지되었거나 등록이 취소된 계정입니다. 관리자에게 문의하세요.', { gone: true });
        await check(users, u, password, u.pw, '비밀번호');
        await write(users, [u.email, '잠금 풀기(비밀번호)', 'login']);
        pinFails.delete(sub);
      }),

    /** 본인의 비밀번호 바꾸기(현재 비밀번호 확인) */
    changePassword: (sub, current, next) =>
      exclusive(async () => {
        const bad = passwordProblem(next);
        if (bad) fail(bad);
        const users = await read();
        const u = users.find((x) => x.sub === sub) ?? fail('로그인한 계정을 찾을 수 없습니다.');
        await check(users, u, current, u.pw, '현재 비밀번호');
        u.pw = await hashSecret(next);
        await write(users, [u.email, '비밀번호 바꿈', 'password']);
      }),

    /** 기본 관리자가 비밀번호를 잊었을 때: 복구 코드가 맞으면 새 비밀번호로 바꾸고 새 복구 코드를 돌려줍니다(예전 코드는 못 씀). */
    recover: ({ email, code, password }) =>
      exclusive(async () => {
        const mail = mailOf(email);
        if (!defaultMail || mail !== defaultMail) fail('복구 코드는 기본 관리자만 쓸 수 있습니다. 관리자에게 비밀번호 초기화를 요청하세요.');
        const bad = passwordProblem(password);
        if (bad) fail(bad);
        const users = await read();
        const u = find(users, mail);
        if (!u || u.pending || !curRecovery) fail('복구 코드가 없습니다. 이메일을 넣고 비밀번호를 만드세요.');
        await check(users, u, codeOf(code), curRecovery, '복구 코드');
        u.pw = await hashSecret(password);
        const recoveryCode = newCode();
        curRecovery = await hashSecret(codeOf(recoveryCode));
        await write(users, [mail, '복구 코드로 비밀번호 재설정(새 복구 코드 만듦)', 'password']);
        return { recoveryCode };
      }),

    /** 기본 관리자 본인이 복구 코드를 새로 만듭니다(현재 비밀번호 확인, 예전 코드는 못 씀). */
    renewRecovery: (sub, password) =>
      exclusive(async () => {
        const users = await read();
        const u = users.find((x) => x.sub === sub) ?? fail('로그인한 계정을 찾을 수 없습니다.');
        if (!isDefault(u)) fail('복구 코드는 기본 관리자만 만들 수 있습니다.');
        await check(users, u, password, u.pw, '비밀번호');
        const recoveryCode = newCode();
        curRecovery = await hashSecret(codeOf(recoveryCode));
        await write(users, [u.email, '복구 코드 새로 만듦', 'password']);
        return { recoveryCode };
      }),

    /** 화면에 보여 줄 목록(sub·해시는 빼고). pending=가입 신청, hasPassword=false는 "비밀번호 만들기 전" */
    list: () =>
      exclusive(async () =>
        (await read()).map((u) => ({
          email: u.email,
          role: u.role,
          addedAt: u.addedAt,
          disabled: !!u.disabled,
          pending: !!u.pending,
          hasPassword: !!u.pw,
          hasPin: !!u.pin,
          isDefaultAdmin: isDefault(u),
        })),
      ),

    /** 가입 신청 승인(역할을 줌) */
    approve: (email, role, actorEmail) =>
      exclusive(async () => {
        if (!ROLES.includes(role)) fail('알 수 없는 역할입니다.');
        const users = await read();
        const u = need(users, email);
        if (!u.pending) fail('이미 승인된 계정입니다.');
        // 기본 관리자는 역할을 내릴 수 없으므로(setRole) 처음부터 관리 역할로만 승인합니다.
        if (isDefault(u) && role !== 'admin') fail('기본 관리자는 [관리] 역할로 승인하세요.');
        if (approved(users).length >= MAX_USERS) fail(`계정은 최대 ${MAX_USERS}명입니다. 먼저 쓰지 않는 계정을 지우세요.`);
        if (role === 'admin' && adminCount(users) >= MAX_ADMINS) fail(`관리자는 최대 ${MAX_ADMINS}명입니다. 다른 역할로 승인하세요.`);
        u.pending = false;
        u.role = role;
        await write(users, [actorEmail, `${u.email} 가입 승인(${ROLE_KO[role]})`, 'signup']);
      }),

    /** 가입 신청이면 거절, 승인된 계정이면 삭제. 자기 자신·기본 관리자·마지막 관리자는 지울 수 없습니다. */
    remove: (email, actorEmail) =>
      exclusive(async () => {
        const users = await read();
        const u = need(users, email);
        if (u.email === mailOf(actorEmail)) fail('자기 자신은 지울 수 없습니다.');
        if (isDefault(u)) fail('기본 관리자는 지울 수 없습니다.');
        if (isActiveAdmin(u) && activeAdminCount(users) < 2) fail('마지막 관리자는 지울 수 없습니다.');
        users.splice(users.indexOf(u), 1);
        await write(users, [actorEmail, `${u.email} ${u.pending ? '가입 거절' : '계정 삭제'}`, 'signup']);
      }),

    /**
     * 관리자가 다른 사람의 비밀번호를 지우고 일회용 초기화 코드를 만들어 { code }로 돌려줍니다(해시만 저장, 다시 볼 수 없음).
     * 그 사람은 이 코드와 새 비밀번호를 넣어 다시 만듭니다. 다시 초기화하면 예전 코드는 못 씁니다. 자기 자신·기본 관리자는 안 됨.
     */
    resetPassword: (email, actorEmail) =>
      exclusive(async () => {
        const users = await read();
        const u = need(users, email);
        if (u.email === mailOf(actorEmail)) fail('자기 비밀번호는 [비밀번호 바꾸기]에서 바꾸세요.');
        // 비밀번호가 없는 기본 관리자(예전 목록)는 다른 관리자가 초기화 코드를 줄 수 있어야 들어옵니다(이미 있는 비밀번호는 못 지움).
        if (isDefault(u) && u.pw) fail('기본 관리자의 비밀번호는 초기화할 수 없습니다(기본 관리자는 복구 코드로 재설정).');
        if (u.pending) fail('가입 신청은 먼저 승인하세요.');
        u.pw = null;
        u.pin = null; // 초기화한 계정은 예전 PIN으로도 풀 수 없게(비밀번호를 새로 만든 뒤 PIN도 다시 만듦)
        u.fails = 0;
        u.waitUntil = null;
        if (u.sub) pinFails.delete(u.sub);
        const code = newCode();
        u.resetCode = await hashSecret(codeOf(code));
        await write(users, [actorEmail, `${u.email} 비밀번호 초기화(초기화 코드 만듦)`, 'password']);
        return { code };
      }),

    setRole: (email, role, actorEmail) =>
      exclusive(async () => {
        if (!ROLES.includes(role)) fail('알 수 없는 역할입니다.');
        const users = await read();
        const u = need(users, email);
        if (u.pending) fail('가입 신청은 [승인]에서 역할을 정하세요.');
        if (u.role === role) return;
        if (isDefault(u) && role !== 'admin') fail('기본 관리자는 [관리] 역할로만 바꿀 수 있습니다.'); // 관리로 올리는 것만 됨
        if (role === 'admin' && adminCount(users) >= MAX_ADMINS) fail(`관리자는 최대 ${MAX_ADMINS}명입니다. 먼저 다른 관리자를 내리세요.`);
        if (isActiveAdmin(u) && activeAdminCount(users) < 2) fail('마지막 관리자는 내릴 수 없습니다. 먼저 다른 관리자를 추가하세요.');
        const was = u.role;
        u.role = role;
        await write(users, [actorEmail, `${u.email} 역할 변경(${ROLE_KO[was]} → ${ROLE_KO[role]})`, 'role']);
      }),

    /** actorEmail: 이 동작을 하는 관리자(자기 자신·기본 관리자는 사용 중지할 수 없음) */
    setDisabled: (email, disabled, actorEmail) =>
      exclusive(async () => {
        const users = await read();
        const u = need(users, email);
        if (u.pending) fail('가입 신청은 승인하거나 거절하세요.');
        if (disabled && u.email === mailOf(actorEmail)) fail('자기 자신은 사용 중지할 수 없습니다.');
        if (disabled && isDefault(u)) fail('기본 관리자는 사용 중지할 수 없습니다.');
        if (disabled && isActiveAdmin(u) && activeAdminCount(users) < 2) fail('마지막 관리자는 사용 중지할 수 없습니다. 먼저 다른 관리자를 추가하세요.');
        u.disabled = !!disabled;
        await write(users, [actorEmail, `${u.email} ${disabled ? '사용 중지' : '다시 사용'}`, 'role']);
      }),

    /** 기록(오래된 것부터) */
    log: () => exclusive(async () => (await read(), curLog.slice())),

    /** 데이터가 있던 PC에서 계정 목록을 새로 만든 시각(ISO). 없거나 관리자가 확인했으면 null */
    rebuiltAt: () => exclusive(async () => (await read(), curRebuilt)),

    /** 관리자가 위 경고를 확인함(기록에 남기고 경고를 지움) */
    ackRebuilt: (actorEmail) =>
      exclusive(async () => {
        const users = await read();
        if (!curRebuilt) return;
        curRebuilt = null;
        await write(users, [actorEmail, '계정 목록을 새로 만든 경고 확인', 'other']);
      }),

    /** 로그인한 계정의 지금 상태(역할·중지 여부). 목록에서 빠졌으면 null. 로그인 때 복사해 둔 값이 낡았을 수 있어 호출 때마다 다시 읽습니다. */
    current: (sub) =>
      exclusive(async () => {
        const u = (await read()).find((x) => x.sub === sub);
        return u && !u.pending ? { email: u.email, role: u.role, disabled: !!u.disabled, isDefaultAdmin: isDefault(u) } : null;
      }),

    hasPin: (sub) => exclusive(async () => !!(await read()).find((u) => u.sub === sub)?.pin),

    /** 6자리 숫자. scrypt 해시+솔트만 저장합니다(백업에는 들어가지 않음). */
    setPin: (sub, pin) =>
      exclusive(async () => {
        if (!PIN_RE.test(String(pin))) fail('PIN은 숫자 6자리여야 합니다.');
        const users = await read();
        const u = users.find((x) => x.sub === sub) ?? fail('로그인한 계정을 찾을 수 없습니다.');
        const had = !!u.pin;
        u.pin = await hashSecret(pin);
        await write(users, [u.email, had ? 'PIN 바꿈' : 'PIN 만듦', 'password']);
        pinFails.delete(sub);
      }),

    /**
     * { ok: true } · { ok: false, left } 남은 시도 · { ok: false, locked: true } 5회 연속 실패(PIN을 지우므로 비밀번호로 다시 로그인)
     * · { ok: false, noPin: true } PIN이 아직 없음
     */
    verifyPin: (sub, pin) =>
      exclusive(async () => {
        const users = await read();
        const u = users.find((x) => x.sub === sub);
        if (!u || u.disabled || u.pending) return { ok: false, disabled: true };
        if (!u.pin) return { ok: false, noPin: true };
        if (await matches(pin, u.pin)) {
          pinFails.delete(sub);
          return { ok: true };
        }
        const n = (pinFails.get(sub) ?? 0) + 1;
        if (n >= PIN_MAX_FAILS) {
          u.pin = null;
          await write(users, [u.email, 'PIN 5회 실패로 로그아웃', 'login']);
          pinFails.delete(sub);
          return { ok: false, locked: true };
        }
        pinFails.set(sub, n);
        return { ok: false, left: PIN_MAX_FAILS - n };
      }),
  };
}

module.exports = { createUserStore, passwordProblem };
