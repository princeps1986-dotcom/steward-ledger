// 계정·역할 목록(%APPDATA%\StewardLedger\users.bin, IndexedDB 밖·백업 제외)과 자동 잠금 해제용 PIN.
// 규칙은 docs/plans/권한-체계-계획.md 4·6장: 목록이 비었을 때 처음 로그인한 사람이 관리자, 이메일 사전 등록 → 첫 로그인에서 sub 결합,
// 목록에 없거나 사용 중지된 계정은 거절, 최대 10명, 관리자 1~2명(마지막 관리자는 내리거나 중지할 수 없음).
// 목록은 Windows 보안 저장소(DPAPI)로 잠가 두므로 메모장으로 고치면 풀리지 않아 로그인이 거절됩니다. 지우면 데이터 열쇠 파일에 적어 둔
// 관리자(앵커, electron/dataKey.cjs)만 다시 관리자가 됩니다. 예전 평문 users.json은 한 번 옮긴 뒤 지우고, 그 뒤로 들어온 평문은 거절합니다.
// 한계: 같은 Windows 계정에서 DPAPI를 푸는 프로그램을 짜면 고칠 수 있습니다(헌금 데이터 암호화와 같은 수준).
// 잠그기·풀기(seal·open)와 앵커(anchor)를 받아 쓰므로 Electron 없이 시험할 수 있습니다(src/services/userStore.test.ts).
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { writeKeyFile } = require('./pcKey.cjs');

const scrypt = promisify(crypto.scrypt);
const ROLES = ['admin', 'finance', 'viewer'];
const MAX_USERS = 10;
const MAX_ADMINS = 2;
const PIN_MAX_FAILS = 5;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PIN_RE = /^\d{6}$/;
const MAX_LOG = 100;
const CORRUPT = '계정 목록 파일을 읽을 수 없습니다. 이 PC의 소유자가 파일(users.bin)을 확인하세요.';

const fail = (msg) => {
  throw new Error(msg);
};

/**
 * seal(text) → Buffer: 잠그기 · open(buf) → text: 풀기(못 풀면 throw)
 * anchor: { get() → { state: 'none'|'lost'|'ok', admins, sealed }, set({ admins, sealed }) } (electron/dataKey.cjs의 getAnchor·setAnchor)
 */
function createUserStore({ dir, now = Date.now, seal, open, anchor }) {
  const file = path.join(dir, 'users.bin');
  const legacyFile = path.join(dir, 'users.json'); // 예전 평문 목록(옮긴 뒤 지움)
  // 읽고 고쳐 쓰는 동작을 한 줄로 세워, 동시에 불려도 서로의 변경을 덮어쓰지 않게 합니다.
  let chain = Promise.resolve();
  const exclusive = (fn) => {
    const run = chain.then(fn);
    chain = run.catch(() => undefined);
    return run;
  };
  let curLog = [];
  // 데이터가 이미 있는 PC에서 계정 목록을 새로 만든 시각(관리자가 확인하면 지움). 누가 users.json을 바꿔 관리자가 된 흔적을 남깁니다.
  let curRebuilt = null;
  // 데이터 열쇠가 있으면(풀리지 않아도) 이 PC에서 이미 데이터를 쓴 적이 있습니다.
  const hadData = async () => (await anchor.get()).state !== 'none';
  const pinFails = new Map(); // sub → 연속 실패 횟수(메모리에만: 앱을 다시 켜면 어차피 구글 로그인부터)

  const readOrNull = (f) => fs.readFile(f).catch((err) => (err.code === 'ENOENT' ? null : Promise.reject(err)));
  const empty = () => {
    curLog = [];
    curRebuilt = null;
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
      // 앵커를 지금 목록과 맞춥니다(같으면 쓰지 않음). 열쇠를 새로 만든 직후 비어 있는 앵커도 다음 읽기에서 채워집니다.
      // 열쇠 파일이 없으면(none) 여기서 새 열쇠를 만들지 않습니다. 옮기다 멈춰 남은 평문(또는 나중에 들어온 평문)은 지웁니다.
      if ((await anchor.get()).state === 'ok') await syncAnchor(users);
      if (await readOrNull(legacyFile)) await fs.unlink(legacyFile).catch(() => undefined);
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
    writeKeyFile(file, await seal(JSON.stringify({ version: 1, users, log: curLog, ...(curRebuilt ? { rebuiltAt: curRebuilt } : {}) })));
  const adminsOf = (users) => users.filter((u) => u.role === 'admin' && !u.disabled).map((u) => ({ sub: u.sub ?? null, email: u.email }));
  /** 데이터 열쇠 파일의 앵커를 지금 관리자와 맞춥니다(같으면 쓰지 않음). 열쇠를 못 풀면 건너뜁니다. */
  async function syncAnchor(users) {
    const a = await anchor.get();
    if (a.state === 'lost') return;
    const admins = adminsOf(users);
    if (a.state === 'ok' && a.sealed && JSON.stringify(a.admins) === JSON.stringify(admins)) return;
    await anchor.set({ admins, sealed: true });
  }
  // 기록(로그인·계정 변경, 최근 100건)은 계정 목록과 한 파일에 둡니다. 이메일·역할만 적고 토큰·PIN은 없습니다. 읽기→쓰기는 exclusive 안이라 curLog가 섞이지 않습니다.
  // 목록을 먼저 쓰고 앵커를 나중에 씁니다(중간에 멈춰 앵커가 낡아도 목록이 없어졌을 때의 복구에만 쓰임).
  const write = async (users, ...notes) => {
    curLog = [...curLog, ...notes.map(([who, text]) => ({ at: new Date(now()).toISOString(), who: mailOf(who), text }))].slice(-MAX_LOG);
    await save(users);
    await syncAnchor(users);
  };
  // 거절 기록은 덤입니다: 기록을 쓰다 실패해도(디스크 오류 등) 원래의 거절 사유가 가려지지 않게 오류를 삼킵니다.
  const note = (users, who, text) => write(users, [who, text]).catch(() => undefined);
  const find = (users, email) => users.find((u) => u.email === email);
  const adminCount = (users) => users.filter((u) => u.role === 'admin').length;
  const activeAdminCount = (users) => users.filter((u) => u.role === 'admin' && !u.disabled).length;
  const newUser = (sub, email, role) => ({ sub, email, role, addedAt: new Date(now()).toISOString(), disabled: false, pin: null });
  const mailOf = (email) => String(email ?? '').trim().toLowerCase();
  const need = (users, email) => find(users, mailOf(email)) ?? fail('등록되지 않은 이메일입니다.');

  return {
    /**
     * 로그인한 구글 계정이 이 앱을 써도 되는지 확인하고 역할을 돌려줍니다({ sub, email, role }). 아니면 사유 문구로 거절.
     * 목록이 비어 있으면 이 사람이 관리자로 등록됩니다(이 PC의 첫 사용자라는 전제).
     */
    admit: ({ sub, email }) =>
      exclusive(async () => {
        const mail = mailOf(email);
        const users = await read();
        const first = users.length === 0;
        let user;
        let rebuilt = false;
        if (users.length === 0) {
          // 목록이 없어졌을 때: 데이터 열쇠 파일에 관리자가 적혀 있으면 그 계정만 다시 관리자가 됩니다(파일을 지워 관리자가 되는 길을 막음).
          const a = await anchor.get();
          const anchored = a.state === 'ok' && Array.isArray(a.admins) && a.admins.length ? a.admins : null;
          if (anchored && !anchored.some((x) => (x.sub ? x.sub === sub : x.email === mail))) {
            fail('계정 목록이 없습니다. 이 PC의 관리자가 먼저 로그인해야 목록이 다시 만들어집니다.');
          }
          user = newUser(sub, mail, 'admin');
          users.push(user);
          if (await hadData()) {
            rebuilt = true;
            curRebuilt = new Date(now()).toISOString();
          }
        } else {
          user = users.find((u) => u.sub === sub);
          if (!user) {
            user = users.find((u) => !u.sub && u.email === mail); // 사전 등록: 첫 로그인에서 sub를 묶습니다.
            if (user) {
              user.sub = sub;
            }
          }
          // 거절도 기록합니다(구글 로그인을 마친 계정만 여기까지 오므로 아무나 기록을 채울 수는 없음).
          if (!user) {
            await note(users, mail, '로그인 거절(등록되지 않은 계정)');
            fail('등록되지 않은 계정입니다. 관리자에게 이메일 등록을 요청하세요.');
          }
          if (user.disabled) {
            await note(users, mail, '로그인 거절(사용 중지된 계정)');
            fail('사용이 중지된 계정입니다. 관리자에게 문의하세요.');
          }
          if (user.email !== mail) {
            user.email = mail; // 구글 계정의 이메일이 바뀐 경우 sub로 알아보고 표시만 고칩니다.
          }
        }
        await write(users, [mail, rebuilt ? '로그인(계정 목록이 없어 관리자로 등록. 이 PC에는 이미 데이터가 있었음)' : first ? '로그인(처음 관리자로 등록)' : '로그인']);
        pinFails.delete(sub);
        return { sub, email: user.email, role: user.role };
      }),

    /** 화면에 보여 줄 목록(sub·PIN 해시는 빼고). registered=false는 아직 한 번도 로그인하지 않은 사전 등록 */
    list: () =>
      exclusive(async () =>
        (await read()).map((u) => ({ email: u.email, role: u.role, addedAt: u.addedAt, disabled: u.disabled, registered: !!u.sub, hasPin: !!u.pin })),
      ),

    /** 이메일 사전 등록. 목록이 비어 있으면(처음 로그인한 사람이 관리자가 되는 중) 거절 */
    add: ({ email, role }, actorEmail) =>
      exclusive(async () => {
        const mail = mailOf(email);
        if (!EMAIL_RE.test(mail)) fail('이메일 형식이 올바르지 않습니다.');
        if (!ROLES.includes(role)) fail('알 수 없는 역할입니다.');
        const users = await read();
        if (users.length === 0) fail('처음 로그인한 계정이 관리자가 됩니다. 먼저 로그인하세요.');
        if (users.length >= MAX_USERS) fail(`계정은 최대 ${MAX_USERS}명까지 등록할 수 있습니다.`);
        if (find(users, mail)) fail('이미 등록된 이메일입니다.');
        if (role === 'admin' && adminCount(users) >= MAX_ADMINS) fail(`관리자는 최대 ${MAX_ADMINS}명입니다. 먼저 다른 관리자를 내리세요.`);
        users.push(newUser(null, mail, role));
        await write(users, [actorEmail, `${mail} 등록(${role})`]);
      }),

    setRole: (email, role, actorEmail) =>
      exclusive(async () => {
        if (!ROLES.includes(role)) fail('알 수 없는 역할입니다.');
        const users = await read();
        const u = need(users, email);
        if (u.role === role) return;
        if (role === 'admin' && adminCount(users) >= MAX_ADMINS) fail(`관리자는 최대 ${MAX_ADMINS}명입니다. 먼저 다른 관리자를 내리세요.`);
        if (u.role === 'admin' && !u.disabled && activeAdminCount(users) < 2) fail('마지막 관리자는 내릴 수 없습니다. 먼저 다른 관리자를 추가하세요.');
        const was = u.role;
        u.role = role;
        await write(users, [actorEmail, `${u.email} 역할 변경(${was} → ${role})`]);
      }),

    /** actorEmail: 이 동작을 하는 관리자(자기 자신은 사용 중지할 수 없음) */
    setDisabled: (email, disabled, actorEmail) =>
      exclusive(async () => {
        const users = await read();
        const u = need(users, email);
        if (disabled && u.email === mailOf(actorEmail)) fail('자기 자신은 사용 중지할 수 없습니다.');
        if (disabled && u.role === 'admin' && !u.disabled && activeAdminCount(users) < 2) fail('마지막 관리자는 사용 중지할 수 없습니다. 먼저 다른 관리자를 추가하세요.');
        u.disabled = !!disabled;
        await write(users, [actorEmail, `${u.email} ${disabled ? '사용 중지' : '사용 재개'}`]);
      }),

    /** 최근 기록(오래된 것부터) */
    log: () => exclusive(async () => (await read(), curLog.slice())),

    /** 데이터가 있던 PC에서 계정 목록을 새로 만든 시각(ISO). 없거나 관리자가 확인했으면 null */
    rebuiltAt: () => exclusive(async () => (await read(), curRebuilt)),

    /** 관리자가 위 경고를 확인함(기록에 남기고 경고를 지움) */
    ackRebuilt: (actorEmail) =>
      exclusive(async () => {
        const users = await read();
        if (!curRebuilt) return;
        curRebuilt = null;
        await write(users, [actorEmail, '계정 목록을 새로 만든 경고 확인']);
      }),

    /** 로그인한 계정의 지금 상태(역할·중지 여부). 목록에서 빠졌으면 null. 로그인 때 복사해 둔 값이 낡았을 수 있어 호출 때마다 다시 읽습니다. */
    current: (sub) =>
      exclusive(async () => {
        const u = (await read()).find((x) => x.sub === sub);
        return u ? { email: u.email, role: u.role, disabled: !!u.disabled } : null;
      }),

    hasPin: (sub) => exclusive(async () => !!(await read()).find((u) => u.sub === sub)?.pin),

    /** 6자리 숫자. scrypt 해시+솔트만 저장합니다(백업에는 들어가지 않음). */
    setPin: (sub, pin) =>
      exclusive(async () => {
        if (!PIN_RE.test(String(pin))) fail('PIN은 숫자 6자리여야 합니다.');
        const users = await read();
        const u = users.find((x) => x.sub === sub) ?? fail('로그인한 계정을 찾을 수 없습니다.');
        const salt = crypto.randomBytes(16);
        u.pin = { salt: salt.toString('base64'), hash: (await scrypt(String(pin), salt, 32)).toString('base64') };
        await write(users);
        pinFails.delete(sub);
      }),

    /**
     * { ok: true } · { ok: false, left } 남은 시도 · { ok: false, locked: true } 5회 연속 실패(PIN을 지우므로 구글 재로그인 후 다시 만들어야 함)
     * · { ok: false, noPin: true } PIN이 아직 없음
     */
    verifyPin: (sub, pin) =>
      exclusive(async () => {
        const users = await read();
        const u = users.find((x) => x.sub === sub);
        if (!u || u.disabled) return { ok: false, disabled: true };
        if (!u.pin) return { ok: false, noPin: true };
        const hash = await scrypt(String(pin), Buffer.from(u.pin.salt, 'base64'), 32);
        if (crypto.timingSafeEqual(hash, Buffer.from(u.pin.hash, 'base64'))) {
          pinFails.delete(sub);
          return { ok: true };
        }
        const n = (pinFails.get(sub) ?? 0) + 1;
        if (n >= PIN_MAX_FAILS) {
          u.pin = null;
          await write(users, [u.email, 'PIN 5회 실패로 잠김']);
          pinFails.delete(sub);
          return { ok: false, locked: true };
        }
        pinFails.set(sub, n);
        return { ok: false, left: PIN_MAX_FAILS - n };
      }),
  };
}

module.exports = { createUserStore, MAX_USERS, MAX_ADMINS, PIN_MAX_FAILS };
