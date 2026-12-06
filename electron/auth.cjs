// 로그인 상태(세션). 이메일 + 비밀번호 확인은 계정 목록(electron/userStore.cjs)이 하고, 여기서는 로그인한 계정과 잠김 여부만 메모리에 둡니다.
// 비밀번호·해시는 두지 않습니다. 시험: src/services/auth.test.ts
/** login(신원): userStore.login처럼 { sub, email, role }을 돌려주거나 사유와 함께 거절하는 함수 */
function createAuth({ login }) {
  let session = null;
  let locked = false; // 화면을 다시 불러온 뒤: 로그인은 두되 PIN·비밀번호로 풀기 전에는 데이터 열쇠를 주지 않습니다.

  return {
    login: async (who) => {
      try {
        session = await login(who);
        locked = false;
        return session;
      } catch (err) {
        session = null; // 실패한 로그인 시도 뒤에는 이전 로그인도 남기지 않습니다.
        throw err;
      }
    },
    logout: () => {
      session = null;
      locked = false;
    },
    lock: () => {
      if (session) locked = true;
    },
    unlock: () => {
      locked = false;
    },
    session: () => session,
    status: () => ({ email: session ? session.email : null, role: session ? session.role : null, locked: !!session && locked }),
  };
}

module.exports = { createAuth };
