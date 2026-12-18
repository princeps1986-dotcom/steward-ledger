import { useCallback, useEffect, useRef, useState } from 'react';
import { runBeforeSignOut } from '../services/auth/closing';
import { setCurrentUser, type CurrentUser } from '../services/auth/currentUser';
import { can } from '../services/auth/roles';
import { prepareData, startOver, type PrepareOutcome } from '../services/auth/prepareData';
import { desktop, type AuthError } from '../services/desktopBridge';
import { setDataKey } from '../services/storage/cipher';
import { messageOf } from '../services/errorMessage';
import { useLock } from './useLock';

/**
 * checking = 로그인 상태 확인 중 · signedOut = 로그인 필요(이메일·비밀번호 화면, src/components/auth/LoginScreen.tsx)
 * preparing = 저장 데이터 열쇠를 받고(필요하면 암호화로 옮기는) 준비 중 · failed = 준비 실패(다시 시도) · keyLost = 열쇠를 풀 수 없는데 데이터가 있음
 * ready = 앱을 열어도 됨 · locked = 자동 잠금(앱은 그대로 두고 가려서, 입력 중이던 내용이 남음. PIN이나 비밀번호로 풂)
 * reloaded = 화면을 다시 불러와 잠김(로그인은 남았지만 앱은 아직 열지 않음. 풀면 데이터를 준비해 엶)
 */
export type AuthPhase = 'checking' | 'signedOut' | 'preparing' | 'failed' | 'keyLost' | 'ready' | 'locked' | 'reloaded';


/** PC앱의 로그인 상태. 브라우저(시연) 모드에서는 로그인 없이 바로 ready. 비밀번호 확인은 main(electron/userStore.cjs), 데이터 준비는 services/auth/prepareData.ts. */
export function useAuthGate() {
  const api = desktop();
  const [phase, setPhase] = useState<AuthPhase>(api ? 'checking' : 'ready');
  const [email, setEmail] = useState<string | null>(null);
  const [role, setRole] = useState<CurrentUser['role'] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [hasPin, setHasPin] = useState(false);
  const [isDefaultAdmin, setIsDefaultAdmin] = useState(false);
  const me = useRef<CurrentUser | null>(null);

  // 로그인 화면·준비 중에 창을 닫으면 백업할 데이터가 아직 화면에 없으므로 '백업 생략'으로 답해 종료가 멈추지 않게 합니다.
  // (앱이 열리면 App이 자기 처리기를 등록하므로 ready 때는 빼 둡니다.)
  useEffect(() => {
    if (!api || phase === 'ready' || phase === 'locked') return;
    return api.onBackupRequest(async () => null);
  }, [api, phase]);

  const finish = useCallback((r: PrepareOutcome) => {
    if (r.ok) {
      setCurrentUser(me.current);
      setPhase('ready');
      void api?.authStatus().then(
        (s) => {
          setHasPin(s.hasPin);
          setIsDefaultAdmin(!!s.isDefaultAdmin);
        },
        () => undefined,
      );
    } else {
      setError(r.error);
      setPhase(r.keyLost ? 'keyLost' : 'failed');
    }
  }, [api]);

  const prepare = useCallback(
    async (who: CurrentUser) => {
      if (!api) return;
      me.current = who;
      setEmail(who.email);
      setRole(who.role);
      setError(null);
      setProgress(null);
      setPhase('preparing');
      finish(await prepareData(api, (done, total) => setProgress({ done, total })));
    },
    [api, finish],
  );

  useEffect(() => {
    if (!api) return;
    let live = true;
    api.authStatus().then(
      (s) => {
        if (!live) return;
        if (!s.email || !s.role) return setPhase('signedOut');
        const who = { email: s.email, role: s.role };
        if (!s.locked) return void prepare(who); // 화면만 다시 불러온 경우 main에 로그인이 남아 있으면 이어서 씁니다.
        // 다시 불러와 잠긴 경우: 풀 때까지 앱을 열지 않고 잠금 화면만 보입니다(useLock이 풀면서 준비).
        me.current = who;
        setEmail(who.email);
        setRole(who.role);
        setHasPin(s.hasPin);
        setPhase('reloaded');
      },
      (e) => {
        if (!live) return;
        setError(messageOf(e));
        setPhase('signedOut');
      },
    );
    return () => {
      live = false;
    };
  }, [api, prepare]);

  /** 이메일 + 비밀번호 로그인. 실패하면 { error, waitSeconds? }를 돌려주고(화면이 칸 아래에 보여 줌), 성공하면 데이터를 준비해 앱을 엽니다. */
  const login = useCallback(
    async (form: { email: string; password: string }): Promise<AuthError | null> => {
      if (!api) return null;
      setError(null);
      const r = await api.authLogin(form).catch((e: unknown) => ({ error: messageOf(e) }));
      if ('error' in r) return r;
      await prepare({ email: r.email, role: r.role });
      return null;
    },
    [api, prepare],
  );

  // 로그아웃·PIN 5회 실패: main의 로그인과 화면의 열쇠·사용자를 모두 버리고 로그인 화면으로 돌아갑니다(앱 화면은 사라짐).
  // 열쇠를 버리기 전에 종료 백업을 합니다(runBeforeSignOut). 백업하는 동안 다시 누른 로그아웃은 같은 일을 기다립니다.
  const doSignOut = useCallback(
    async (why?: string) => {
      const backupError = await runBeforeSignOut();
      await api?.authLogout().catch(() => undefined);
      await setDataKey(null);
      setCurrentUser(null);
      me.current = null;
      setEmail(null);
      setRole(null);
      setHasPin(false);
      setIsDefaultAdmin(false);
      setError(why ?? backupError);
      setPhase('signedOut');
    },
    [api],
  );
  const signingOut = useRef<Promise<void> | null>(null);
  const signOut = useCallback((why?: string) => (signingOut.current ??= doSignOut(why).finally(() => (signingOut.current = null))), [doSignOut]);
  const lockApi = useLock({ api, phase, setPhase, me, signOut, prepare, setHasPin });

  const retry = useCallback(() => (me.current ? prepare(me.current) : undefined), [prepare]);
  /** 열쇠를 잃은 데이터를 모두 지우고 새로 시작(화면이 확인을 받은 뒤에만 부름) */
  const restart = useCallback(async () => {
    if (!api || !can(me.current?.role, 'data:reset')) return; // 관리자만(startOver·main도 한 번 더 확인)
    setError(null);
    setProgress(null);
    setPhase('preparing');
    finish(await startOver(api, me.current?.role, (done, total) => setProgress({ done, total })));
  }, [api, finish]);

  return { phase, email, role, hasPin, isDefaultAdmin, error, progress, login, retry, restart, logout: signOut, ...lockApi };
}
