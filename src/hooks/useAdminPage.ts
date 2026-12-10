import { useCallback, useEffect, useState } from 'react';
import { currentUser } from '../services/auth/currentUser';
import type { Role } from '../services/auth/roles';
import { desktop, type UserEntry } from '../services/desktopBridge';
import { messageOf } from '../services/errorMessage';

/**
 * 관리자 탭: 가입 신청 승인·거절, 계정·역할 관리, 비밀번호 초기화(일회용 초기화 코드를 받음), 기본 관리자의 복구 코드 새로 만들기.
 * 실제 규칙(관리자 1~3명, 최대 10명, 기본 관리자 보호 등)은 main의 userStore가 지키고, 여기서는 오류 문구만 보여 줍니다. 기록은 [계정 기록] 메뉴.
 */
export function useAdminPage() {
  const api = desktop();
  const [users, setUsers] = useState<UserEntry[]>([]);
  const [rebuiltAt, setRebuiltAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    if (!api) return;
    try {
      const [u, l] = await Promise.all([api.usersList(), api.usersLog()]);
      if ('error' in u) return setError(u.error);
      if ('error' in l) return setError(l.error);
      setUsers(u.users);
      setRebuiltAt(l.rebuiltAt ?? null);
    } catch (e) {
      setError(messageOf(e));
    }
  }, [api]);
  useEffect(() => {
    void reload();
  }, [reload]);

  /** 한 가지 변경을 하고 목록을 새로 읽습니다. 성공하면 true */
  const change = useCallback(
    async (fn: () => Promise<{ ok: true } | { error: string }> | undefined): Promise<boolean> => {
      setBusy(true);
      setError(null);
      try {
        const r = await fn();
        if (r && 'error' in r) setError(r.error);
        await reload();
        return !r || !('error' in r);
      } catch (e) {
        setError(messageOf(e));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [reload],
  );

  /** 기본 관리자 본인의 복구 코드 새로 만들기(현재 비밀번호 확인). 성공하면 { code }, 실패하면 { error } */
  const renewRecovery = useCallback(
    async (password: string): Promise<{ code: string } | { error: string }> => {
      const r = await api?.authRenewRecovery(password).catch((e: unknown) => ({ error: messageOf(e) }));
      if (!r) return { error: '이 PC 앱에서만 할 수 있습니다.' };
      return 'error' in r ? { error: r.error } : { code: r.recoveryCode };
    },
    [api],
  );

  /** 비밀번호 초기화. 성공하면 그 사람에게 전해 줄 초기화 코드(한 번만 받음), 실패하면 null(오류는 error에) */
  const resetPassword = useCallback(
    async (email: string): Promise<string | null> => {
      let code: string | null = null;
      const ok = await change(() =>
        api?.usersResetPassword(email).then((r) => {
          if ('code' in r) code = r.code;
          return r;
        }),
      );
      return ok ? code : null;
    },
    [api, change],
  );

  return {
    users: users.filter((u) => !u.pending),
    requests: users.filter((u) => u.pending),
    rebuiltAt,
    error,
    busy,
    me: currentUser()?.email ?? null,
    approve: (email: string, role: Role) => change(() => api?.usersApprove(email, role)),
    remove: (email: string) => change(() => api?.usersRemove(email)),
    resetPassword,
    setRole: (email: string, role: Role) => change(() => api?.usersSetRole(email, role)),
    setDisabled: (email: string, disabled: boolean) => change(() => api?.usersSetDisabled(email, disabled)),
    ackRebuilt: () => change(() => api?.usersAckRebuilt()),
    renewRecovery,
  };
}
