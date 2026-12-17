import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useAuthGate } from '../../hooks/useAuthGate';
import { SessionContext, type Session } from '../../hooks/useSession';
import { useClosingNotice } from '../../services/auth/closing';
import { can } from '../../services/auth/roles';
import { autoBackupLabel } from '../../services/domain/dates';
import { onlyDigits } from '../../services/domain/amount';
import { desktop } from '../../services/desktopBridge';
import { Notice } from '../shared/Notice';
import { AuthCard, FIELD, FieldError, LABEL, LINK_BUTTON, MAIN_BUTTON } from './AuthCard';
import { LoginScreen } from './LoginScreen';
import { PasswordField } from './PasswordField';

interface LockProps {
  email: string | null;
  hasPin: boolean;
  reloaded?: boolean;
  unlockWithPin(pin: string): Promise<string | null>;
  unlockWithPassword(password: string): Promise<string | null>;
  logout(): void;
}

/**
 * 데이터 열쇠를 잃었을 때 되살릴 방법. 자동 백업은 다른 열쇠 파일로 잠겨 있어, 데이터 열쇠 파일만 깨졌으면 열립니다.
 * 모두 지우기 전에 이 PC에서 정말 열리는 종료 백업이 있는지 확인해 알려 줍니다.
 */
function KeyLostHelp() {
  const [found, setFound] = useState<string | null | undefined | false>(undefined); // undefined = 확인 중, null = 없음, false = 확인하지 못함
  useEffect(() => {
    let alive = true;
    void (async () => {
      const api = desktop();
      // verifyBackupFile의 ''만 통과: 열쇠가 맞고 끝까지 온전한 파일
      for (const b of (await api?.listAutoBackups()) ?? []) if ((await api?.verifyBackupFile?.(b.path)) === '') return b.name;
      return null;
    })().then(
      (v) => alive && setFound(v),
      () => alive && setFound(false),
    );
    return () => {
      alive = false;
    };
  }, []);
  return (
    <p className="mt-4 text-sm text-gray-700">
      {found === undefined
        ? '이 PC의 자동 백업을 열 수 있는지 확인하는 중…'
        : found === false
          ? '자동 백업 폴더를 읽지 못해 쓸 수 있는 자동 백업이 있는지 확인하지 못했습니다. 새로 시작하기 전에 앱을 닫았다가 다시 실행해 보세요.'
          : found
          ? `이 PC에서 열 수 있는 자동 백업이 있습니다(${autoBackupLabel(found)}). 새로 시작한 뒤 [설정 정보] → [백업 파일 복원] → [전체 복원]에서 이 날짜를 고르면 그때 내용으로 되살릴 수 있습니다. 교회 정보와 도장은 다시 입력하세요.`
          : '이 PC에서 열 수 있는 자동 백업이 없습니다. 수동 백업 파일(백업 암호로 만든 파일)이 있으면 새로 시작한 뒤 [설정 정보]에서 복원할 수 있습니다.'}
    </p>
  );
}

/** 자동 잠금 화면: PIN(6자리)이나 비밀번호로 풉니다. 아래 앱은 지우지 않고 가려만 두어 입력 중이던 내용이 남습니다. */
function LockScreen({ email, hasPin, reloaded = false, unlockWithPin, unlockWithPassword, logout }: LockProps) {
  const [usePassword, setUsePassword] = useState(!hasPin);
  const [secret, setSecret] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const closing = useClosingNotice();
  // 열려 있던 대화상자(Radix)는 body 쪽에 따로 붙어 포커스를 붙잡으므로, 잠금 화면 말고 body의 다른 요소는 모두 inert로 막았다가 풀 때 되돌립니다.
  useEffect(() => {
    const others = [...document.body.children].filter((el) => !el.hasAttribute('data-lock-screen') && !el.hasAttribute('inert'));
    for (const el of others) el.setAttribute('inert', '');
    return () => {
      for (const el of others) el.removeAttribute('inert');
    };
  }, []);
  // PIN이 없어지면(5회 실패 등) 비밀번호 칸으로 바꿉니다.
  useEffect(() => {
    if (!hasPin) setUsePassword(true);
  }, [hasPin]);
  const pinMode = hasPin && !usePassword;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(await (pinMode ? unlockWithPin(secret) : unlockWithPassword(secret)));
    setBusy(false);
    setSecret('');
  };
  const switchMode = () => {
    setUsePassword((v) => !v);
    setSecret('');
    setError(null);
  };
  return createPortal(
    // no-print: PDF 저장 위치를 고르는 동안 잠겨도 보고서 파일에 잠금 화면이 찍히지 않게 합니다.
    <div data-lock-screen className="no-print pointer-events-auto fixed inset-0 z-[100] overflow-auto" role="dialog" aria-modal="true" aria-label="잠금">
      <AuthCard
        title="잠겨 있습니다"
        lead={reloaded ? `${email ?? ''} 계정의 화면을 다시 불러와 잠갔습니다. 저장하지 않은 입력은 사라졌습니다.` : `${email ?? ''} 계정의 화면을 잠갔습니다. 입력하던 내용은 그대로입니다.`}
      >
        {closing ? (
          <div className="space-y-3" role="status">
            <p className="text-base font-semibold text-gray-800">종료 전에 데이터를 백업하고 있습니다. 끝나면 앱이 자동으로 종료됩니다.</p>
            <button type="button" className="btn h-11" onClick={() => void desktop()?.skipBackup()}>
              백업 없이 종료
            </button>
          </div>
        ) : (
          <form onSubmit={(e) => void submit(e)}>
            {pinMode ? (
              <>
                <label htmlFor="lock-pin" className={LABEL}>
                  PIN 6자리
                </label>
                <input
                  id="lock-pin"
                  type="password"
                  inputMode="numeric"
                  autoFocus
                  maxLength={6}
                  className={`${FIELD} text-center text-2xl tracking-[0.5em]`}
                  aria-label="PIN 6자리"
                  value={secret}
                  onChange={(e) => setSecret(onlyDigits(e.target.value))}
                />
              </>
            ) : (
              <PasswordField key="pw" label="비밀번호" value={secret} onChange={setSecret} autoFocus />
            )}
            <FieldError text={error} />
            <button type="submit" className={`${MAIN_BUTTON} mt-6`} disabled={busy || (pinMode ? secret.length !== 6 : !secret)}>
              잠금 풀기
            </button>
          </form>
        )}
        <p className="mt-5 flex gap-4">
          {hasPin && !closing ? (
            <button type="button" className={LINK_BUTTON} onClick={switchMode}>
              {pinMode ? '비밀번호로 풀기' : 'PIN으로 풀기'}
            </button>
          ) : null}
          <button type="button" className={LINK_BUTTON} onClick={logout}>
            로그아웃
          </button>
        </p>
      </AuthCard>
    </div>,
    document.body,
  );
}

/** PC앱은 이메일·비밀번호 로그인과 저장 데이터 준비(열쇠·암호화 이전)가 끝나야 앱을 그립니다. 브라우저(시연) 모드는 그대로 통과합니다. */
export function AuthGate({ children }: { children: ReactNode }) {
  const g = useAuthGate();
  const [confirmingRestart, setConfirmingRestart] = useState(false);
  const { logout } = g;
  const session = useMemo<Session | null>(
    () => (g.email && g.role ? { email: g.email, role: g.role, hasPin: g.hasPin, lock: g.lock, logout: () => void logout(), setPin: g.setPin, changePassword: g.changePassword } : null),
    [g.email, g.role, g.hasPin, g.lock, logout, g.setPin, g.changePassword],
  );
  if (g.phase === 'ready' && !g.email) return <>{children}</>; // 로그인이 없는 브라우저(시연) 모드: 래퍼 없이 예전 그대로
  const lockProps = { email: g.email, hasPin: g.hasPin, unlockWithPin: g.unlockWithPin, unlockWithPassword: g.unlockWithPassword, logout: () => void g.logout() };
  if (g.phase === 'ready' || g.phase === 'locked') {
    const locked = g.phase === 'locked';
    return (
      <SessionContext.Provider value={session}>
        <div className="contents" inert={locked}>
          {children}
        </div>
        {locked ? <LockScreen {...lockProps} /> : null}
      </SessionContext.Provider>
    );
  }
  // 화면을 다시 불러와 잠김: 앱은 아직 열지 않고 잠금 화면만(풀면 데이터를 준비해 엶)
  if (g.phase === 'reloaded') return <LockScreen {...lockProps} reloaded />;
  if (g.phase === 'checking') return null; // 몇 십 밀리초 안에 끝나므로 깜빡임을 피해 비워 둡니다.

  if (g.phase === 'preparing') {
    return (
      <AuthCard title="데이터를 준비하고 있습니다">
        <div className="mb-4 h-8 w-8 animate-spin rounded-full border-4 border-blue-500 border-t-transparent" aria-hidden="true" />
        <p role="status" className="text-base leading-relaxed text-gray-600">
          {g.progress && g.progress.total > 1
            ? `저장된 데이터를 안전하게 암호화하고 있습니다 (${g.progress.done}/${g.progress.total}). 창을 닫거나 전원을 끄지 말고 잠시만 기다려 주세요.`
            : '저장된 데이터를 여는 중입니다.'}
        </p>
      </AuthCard>
    );
  }

  if (g.phase === 'failed') {
    return (
      <AuthCard title="데이터를 준비하지 못했습니다" lead="데이터는 지워지지 않았습니다. 다시 시도해도 같으면 앱을 닫았다가 다시 실행하세요.">
        <Notice message={{ kind: 'error', text: g.error ?? '데이터를 준비하지 못했습니다.' }} />
        <button type="button" className={`${MAIN_BUTTON} mt-5`} onClick={() => void g.retry()}>
          다시 시도
        </button>
      </AuthCard>
    );
  }

  if (g.phase === 'keyLost') {
    return (
      <AuthCard title="데이터를 열 수 없습니다" lead="Windows 계정이 바뀌었거나 열쇠 파일이 깨져 저장된 데이터를 열 수 없습니다.">
        <Notice message={{ kind: 'error', text: g.error ?? '데이터 열쇠를 풀 수 없습니다.' }} />
        <KeyLostHelp />
        <div className="mt-5">
          {!can(g.role, 'data:reset') ? (
            <p className="text-sm font-semibold text-gray-700">모든 데이터를 지우는 일은 관리자만 할 수 있습니다. 관리자에게 문의하세요.</p>
          ) : confirmingRestart ? (
            <div className="space-y-3">
              <p role="alert" className="text-sm font-semibold text-red-700">
                이 PC에 저장된 모든 데이터가 지워지고 되돌릴 수 없습니다. 정말 새로 시작할까요?
              </p>
              <div className="flex gap-2">
                <button type="button" className="btn-danger h-11" onClick={() => void g.restart()}>
                  모두 지우고 새로 시작
                </button>
                <button type="button" className="btn h-11" onClick={() => setConfirmingRestart(false)}>
                  돌아가기
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="btn h-11" onClick={() => setConfirmingRestart(true)}>
              새로 시작…
            </button>
          )}
        </div>
      </AuthCard>
    );
  }

  return <LoginScreen login={g.login} notice={g.error} />;
}
