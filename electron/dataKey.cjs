// 저장 데이터를 잠그는 데이터 열쇠(무작위 256비트): 처음 쓸 때 만들어 Windows 보안 저장소(DPAPI)로 잠가 둡니다. 같은 PC·같은 Windows 계정에서만 풀립니다.
// 백업 키(pcKey.cjs)와 달리 풀 수 없다고 새로 만들지 않습니다: 새 열쇠로는 기존 데이터를 영구히 열 수 없기 때문입니다.
// 풀 수 없으면 code가 DATA_KEY_UNREADABLE인 오류를 던지고 파일은 그대로 둡니다(복구는 새로 시작한 뒤 백업 복원).
// 형식 2: 잠긴 문자열이 {"v":2,"key","admins","sealed"} JSON입니다. 계정 목록(userStore.cjs)이 없어졌을 때 다시 관리자가 될 수 있는 계정(admins)과
// 계정 목록을 잠가 두기 시작했는지(sealed), 예전 버전이 남긴 기본 관리자 복구 코드의 해시(recovery, 이제는 "이 PC에 관리자가 있었음" 표시로만 씀)를 함께 둡니다. 이 파일을 지우면 데이터도 못 여니, 지워서 관리자가 되는 길이 막힙니다.
// 예전 형식(base64 열쇠 하나)도 그대로 읽습니다. 예전 형식 사본은 남기지 않습니다: 같은 열쇠에 앵커가 없는 파일로 되돌려 놓으면 보호를 건너뛸 수 있기 때문입니다.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { writeKeyFile } = require('./pcKey.cjs');

const coded = (code, msg) => Object.assign(new Error(msg), { code });

function createDataKeyStore({ safeStorage, dir, log, stamp }) {
  const file = path.join(dir, 'data-key.bin');
  let promise = null; // 동시에 불려도 한 번만 만들고, 실패하면 다음 호출 때 다시 시도
  // 상태: { key, admins, sealed, recovery }
  const getState = () => (promise ??= load().catch((err) => ((promise = null), Promise.reject(err))));
  const getDataKey = () => getState().then((s) => s.key);

  /** 풀린 문자열 → 상태. 형식이 틀리면 null */
  function parse(text) {
    if (typeof text !== 'string' || !text) return null;
    if (!text.startsWith('{')) {
      const key = Buffer.from(text, 'base64');
      return key.length === 32 ? { key, admins: null, sealed: false, recovery: null } : null;
    }
    try {
      const o = JSON.parse(text);
      const key = Buffer.from(String(o.key), 'base64');
      if (o.v !== 2 || key.length !== 32) return null;
      return { key, admins: Array.isArray(o.admins) ? o.admins : [], sealed: o.sealed === true, recovery: o.recovery && typeof o.recovery.hash === 'string' ? o.recovery : null };
    } catch {
      return null;
    }
  }
  const encode = (key, admins, sealed, recovery) => JSON.stringify({ v: 2, key: key.toString('base64'), admins, sealed, ...(recovery ? { recovery } : {}) });

  async function load() {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) throw coded('DATA_KEY_UNAVAILABLE', '이 PC에서 데이터 암호화를 쓸 수 없습니다.');
    let locked = null;
    try {
      locked = await fs.readFile(file);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err; // 읽기 오류로 새 열쇠를 만들면 기존 데이터를 못 열게 되므로 실패로 알립니다.
    }
    if (!locked) {
      const key = crypto.randomBytes(32);
      await writeKeyFile(file, await safeStorage.encryptStringAsync(encode(key, [], false)));
      return { key, admins: [], sealed: false, recovery: null };
    }
    let result = null;
    let shouldReEncrypt = false;
    try {
      ({ result, shouldReEncrypt } = await safeStorage.decryptStringAsync(locked));
    } catch {
      /* 아래에서 알립니다 */
    }
    const state = parse(result);
    if (!state) {
      throw coded('DATA_KEY_UNREADABLE', '데이터 열쇠를 풀 수 없습니다(Windows 계정이 바뀌었거나 다시 설치됐거나, 열쇠 파일이 깨짐).');
    }
    if (shouldReEncrypt) {
      try {
        await writeKeyFile(file, await safeStorage.encryptStringAsync(result));
      } catch (e) {
        log.warn('data key re-encrypt', e); // 다시 잠그지 못해도 열쇠는 멀쩡하므로 그대로 씁니다.
      }
    }
    return state;
  }

  /**
   * 계정 목록의 기준(앵커). state: none(열쇠 파일 없음, 새 PC) · lost(풀 수 없음, Windows가 바뀜) · ok
   * admins: [{ sub, email }] 계정 목록이 없어졌을 때 관리자로 다시 들어올 수 있는 계정(예전 형식이면 null)
   * recovery: 기본 관리자 복구 코드의 해시({ salt, hash }) 또는 null
   */
  async function getAnchor() {
    // 이미 불러온 열쇠가 있으면 파일이 지워져도 새 PC로 보지 않습니다(앱이 켜진 채 파일을 지우고 첫 관리자가 되어 메모리의 진짜 열쇠를 받는 것을 막음).
    const exists = await fs.access(file).then(() => true, () => false);
    if (!exists && !promise) return { state: 'none', admins: null, sealed: false, recovery: null };
    try {
      const s = await getState();
      return { state: 'ok', admins: s.admins, sealed: s.sealed, recovery: s.recovery };
    } catch (err) {
      if (err.code === 'DATA_KEY_UNREADABLE') return { state: 'lost', admins: null, sealed: false, recovery: null };
      throw err;
    }
  }

  // 앵커 쓰기는 한 줄로 세웁니다(겹쳐 쓰다 예전 내용으로 덮지 않게).
  let anchorChain = Promise.resolve();
  /** 앵커를 적습니다. 열쇠 파일이 없으면 열쇠를 만들고, 열쇠 값은 절대 바꾸지 않습니다(다시 풀어 같은지 확인한 뒤에만 바꿔 씀). */
  function setAnchor({ admins, sealed, recovery = null }) {
    const run = anchorChain.then(async () => {
      const cur = await getState();
      const locked = await safeStorage.encryptStringAsync(encode(cur.key, admins, !!sealed, recovery));
      const back = parse((await safeStorage.decryptStringAsync(locked)).result);
      if (!back || !back.key.equals(cur.key)) throw new Error('데이터 열쇠 파일을 다시 쓰기 전 확인에 실패했습니다. 파일은 그대로 둡니다.');
      await writeKeyFile(file, locked);
      promise = Promise.resolve(back);
    });
    anchorChain = run.catch(() => undefined);
    return run;
  }

  /**
   * 풀 수 없는 열쇠 파일을 .old로 남기고 새 열쇠를 만듭니다. 호출하는 쪽(화면)이 '저장소가 비었거나 사용자가 새로 시작하기로 함'을 확인한 뒤에만 부릅니다.
   * 지금 열쇠가 멀쩡히 풀리면 아무것도 바꾸지 않고 그 열쇠를 돌려줍니다(쓸 수 있는 열쇠를 실수로 버리지 않게).
   */
  async function replaceUnreadable() {
    try {
      return await getDataKey();
    } catch (err) {
      if (err.code !== 'DATA_KEY_UNREADABLE') throw err;
    }
    await fs.rename(file, `${file}.${stamp()}.old`); // 지우지 않고 남겨 둡니다.
    promise = null;
    return getDataKey();
  }

  return { getDataKey, replaceUnreadable, getAnchor, setAnchor };
}

module.exports = { createDataKeyStore };
