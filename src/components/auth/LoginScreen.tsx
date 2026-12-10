import { useEffect, useState, type FormEvent } from 'react';
import { desktop, type AuthError } from '../../services/desktopBridge';
import { messageOf } from '../../services/errorMessage';
import { formatRecoveryCode, passwordOk } from '../../services/auth/password';
import { AuthCard, FIELD, FieldError, LABEL, LINK_BUTTON, MAIN_BUTTON } from './AuthCard';
import { PasswordField } from './PasswordField';
import { PasswordRules } from './PasswordRules';
import { RecoveryCode } from './RecoveryCode';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * 로그인 흐름의 단계: 이메일 → (상태에 따라) 비밀번호 · 비밀번호 만들기/가입하기 · 안내.
 * set = 비밀번호가 없는 계정(예전 구글 계정·초기화됨·처음 쓰는 PC의 기본 관리자), signup = 등록 안 된 이메일
 */
type Step =
  | { kind: 'email' }
  | { kind: 'password'; email: string; isDefaultAdmin: boolean }
  | { kind: 'create'; email: string; mode: 'set' | 'signup'; isDefaultAdmin: boolean; needsCode?: boolean; resetCode?: boolean }
  | { kind: 'done'; email: string; result: 'created' | 'signedUp'; isDefaultAdmin: boolean }
  | { kind: 'status'; email: string; status: 'pending' | 'disabled' | 'wait'; until?: number; isDefaultAdmin: boolean; back?: Step }
  | { kind: 'recover'; email: string }
  | { kind: 'code'; email: string; code: string };

const call = <T,>(p: Promise<T> | undefined): Promise<T | AuthError> => (p ?? Promise.resolve({ error: '이 PC 앱에서만 로그인할 수 있습니다.' } as AuthError)).catch((e: unknown) => ({ error: messageOf(e) }));

/** 로그인·가입·비밀번호 만들기·복구 코드 화면(PC앱). login은 useAuthGate의 것(성공하면 앱을 엶). notice = 로그아웃된 사유 등 */
export function LoginScreen({ login, notice }: { login(form: { email: string; password: string }): Promise<AuthError | null>; notice: string | null }) {
  const api = desktop();
  const [step, setStep] = useState<Step>({ kind: 'email' });
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const go = (next: Step) => {
    setPw('');
    setAgain('');
    setCode('');
    setError(null);
    setStep(next);
  };
  const toStart = () => go({ kind: 'email' });
  /** 5번 틀려 막혔으면 기다리는 안내로(기다린 뒤 [다시 시도]는 막힌 그 화면으로), 아니면 칸 아래에 오류 */
  const showError = (r: AuthError, back: Extract<Step, { email: string }>) => {
    if (r.waitSeconds) go({ kind: 'status', email: back.email, status: 'wait', until: Date.now() + r.waitSeconds * 1000, isDefaultAdmin: 'isDefaultAdmin' in back ? back.isDefaultAdmin : true, back });
    else setError(r.error);
  };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const submitEmail = (ev: FormEvent) => {
    ev.preventDefault();
    const e = email.trim().toLowerCase();
    if (!EMAIL_RE.test(e)) return setError('이메일 형식이 올바르지 않습니다. 예: name@church.org');
    void run(async () => {
      const r = await call(api?.authLookup(e));
      if ('error' in r) return setError(r.error);
      setEmail(e);
      const d = r.isDefaultAdmin;
      if (r.state === 'active') go(r.waitSeconds ? { kind: 'status', email: e, status: 'wait', until: Date.now() + r.waitSeconds * 1000, isDefaultAdmin: d } : { kind: 'password', email: e, isDefaultAdmin: d });
      else if (r.state === 'noPassword') go({ kind: 'create', email: e, mode: 'set', isDefaultAdmin: d, needsCode: !!r.needsCode, resetCode: !!r.resetCode });
      else if (r.state === 'unknown') go({ kind: 'create', email: e, mode: 'signup', isDefaultAdmin: d });
      else go({ kind: 'status', email: e, status: r.state, isDefaultAdmin: d });
    });
  };

  if (step.kind === 'email') {
    return (
      <AuthCard title="로그인" lead="등록된 이메일을 입력하세요. 처음 오신 분도 이메일을 넣고 [다음]을 누르면 가입 안내가 나옵니다.">
        {notice ? (
          <p role="alert" className="mb-5 rounded-lg bg-amber-50 px-3.5 py-2.5 text-sm text-amber-800">
            {notice}
          </p>
        ) : null}
        <form onSubmit={submitEmail} noValidate>
          <label htmlFor="login-email" className={LABEL}>
            이메일
          </label>
          <input id="login-email" type="email" className={FIELD} autoFocus autoComplete="username" spellCheck={false} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@church.org" />
          <FieldError text={error} />
          <button type="submit" className={`${MAIN_BUTTON} mt-6`} disabled={busy || !email.trim()}>
            다음
          </button>
        </form>
      </AuthCard>
    );
  }

  if (step.kind === 'password') {
    const submit = (ev: FormEvent) => {
      ev.preventDefault();
      void run(async () => {
        const r = await login({ email: step.email, password: pw });
        if (r) {
          setPw('');
          showError(r, step);
        }
      });
    };
    return (
      <AuthCard title="비밀번호 입력" lead={<EmailLine email={step.email} onChange={toStart} />}>
        <form onSubmit={submit}>
          <PasswordField label="비밀번호" value={pw} onChange={setPw} autoFocus />
          <FieldError text={error} />
          <button type="submit" className={`${MAIN_BUTTON} mt-6`} disabled={busy || !pw}>
            로그인
          </button>
        </form>
        <p className="mt-5 text-sm text-gray-600">
          {step.isDefaultAdmin ? (
            <>
              비밀번호를 잊으셨나요?{' '}
              <button type="button" className={LINK_BUTTON} onClick={() => go({ kind: 'recover', email: step.email })}>
                복구 코드로 재설정
              </button>
            </>
          ) : (
            '비밀번호를 잊으셨나요? 관리자에게 비밀번호 초기화를 요청하세요.'
          )}
        </p>
      </AuthCard>
    );
  }

  if (step.kind === 'create') {
    const signup = step.mode === 'signup';
    // 넣어야 할 코드: 계정 목록을 다시 만드는 기본 관리자는 복구 코드, 관리자가 초기화한 계정은 초기화 코드
    const codeLabel = step.needsCode ? '복구 코드' : step.resetCode ? '초기화 코드' : null;
    const ready = passwordOk(pw) && pw === again && (!codeLabel || formatRecoveryCode(code).length === 19);
    const submit = (ev: FormEvent) => {
      ev.preventDefault();
      if (!ready) return;
      void run(async () => {
        const form = { email: step.email, password: pw };
        if (signup) {
          const r = await call(api?.authSignUp(form));
          if ('error' in r) return setError(r.error);
          return go({ kind: 'done', email: step.email, result: 'signedUp', isDefaultAdmin: step.isDefaultAdmin });
        }
        const r = await call(api?.authCreatePassword(codeLabel ? { ...form, code } : form));
        if ('error' in r) return showError(r, step);
        go(r.recoveryCode ? { kind: 'code', email: step.email, code: r.recoveryCode } : { kind: 'done', email: step.email, result: 'created', isDefaultAdmin: step.isDefaultAdmin });
      });
    };
    return (
      <AuthCard
        title={signup ? '가입하기' : '비밀번호 만들기'}
        lead={
          signup ? (
            <>
              <EmailLine email={step.email} onChange={toStart} />
              <p className="mt-1">이 이메일로 가입을 신청합니다. 관리자가 승인하고 역할을 정하면 로그인할 수 있습니다.</p>
            </>
          ) : (
            <>
              <EmailLine email={step.email} onChange={toStart} />
              <p className="mt-1">
                {step.needsCode
                  ? '이 PC의 계정 목록이 없어져 다시 만듭니다. 기본 관리자임을 확인하도록 보관해 둔 복구 코드와 새 비밀번호를 넣으세요.'
                  : step.resetCode
                    ? '관리자에게 받은 초기화 코드와 새 비밀번호를 넣으세요. 코드가 없으면 관리자에게 [비밀번호 초기화]를 요청하세요.'
                    : '이 계정에서 쓸 비밀번호를 새로 만드세요.'}
              </p>
            </>
          )
        }
      >
        <form onSubmit={submit} className="space-y-4">
          {codeLabel ? (
            <div>
              <label htmlFor="create-code" className={LABEL}>
                {codeLabel}
              </label>
              <input id="create-code" className={`${FIELD} font-mono tracking-[0.08em]`} autoFocus autoComplete="off" spellCheck={false} value={code} onChange={(e) => setCode(formatRecoveryCode(e.target.value))} placeholder="XXXX-XXXX-XXXX-XXXX" />
            </div>
          ) : null}
          <div>
            <PasswordField label="새 비밀번호" value={pw} onChange={setPw} autoFocus={!codeLabel} autoComplete="new-password" />
            <PasswordRules pw={pw} />
          </div>
          <PasswordField label="새 비밀번호 확인" value={again} onChange={setAgain} autoComplete="new-password" />
          {again ? <PasswordRules pw={pw} again={again} /> : null}
          <FieldError text={error} />
          <button type="submit" className={`${MAIN_BUTTON} !mt-6`} disabled={busy || !ready}>
            {signup ? '가입 신청' : '비밀번호 만들기'}
          </button>
        </form>
      </AuthCard>
    );
  }

  if (step.kind === 'code') {
    return (
      <AuthCard title="복구 코드" lead="기본 관리자가 비밀번호를 잊었을 때 이 코드로 다시 정할 수 있습니다.">
        <RecoveryCode email={step.email} code={step.code} onDone={() => go({ kind: 'done', email: step.email, result: 'created', isDefaultAdmin: true })} />
      </AuthCard>
    );
  }

  if (step.kind === 'done') {
    const created = step.result === 'created';
    return (
      <AuthCard title={created ? '비밀번호를 만들었습니다' : '가입 신청을 보냈습니다'} lead={created ? '새 비밀번호로 다시 로그인하세요.' : '관리자가 승인하고 역할을 정하면 로그인할 수 있습니다.'}>
        {created ? (
          <button type="button" className={MAIN_BUTTON} autoFocus onClick={() => go({ kind: 'password', email: step.email, isDefaultAdmin: step.isDefaultAdmin })}>
            로그인하러 가기
          </button>
        ) : (
          <button type="button" className="btn h-12 w-full rounded-lg text-base" autoFocus onClick={toStart}>
            처음으로
          </button>
        )}
      </AuthCard>
    );
  }

  if (step.kind === 'status') return <StatusCard step={step} onRetry={() => go(step.back ?? { kind: 'password', email: step.email, isDefaultAdmin: step.isDefaultAdmin })} onBack={toStart} />;

  // 복구 코드로 재설정(기본 관리자)
  const ready = formatRecoveryCode(code).length === 19 && passwordOk(pw) && pw === again;
  const submitRecover = (ev: FormEvent) => {
    ev.preventDefault();
    if (!ready) return;
    void run(async () => {
      const r = await call(api?.authRecover({ email: step.email, code, password: pw }));
      if ('error' in r) return showError(r, step);
      go({ kind: 'code', email: step.email, code: r.recoveryCode });
    });
  };
  return (
    <AuthCard title="복구 코드로 재설정" lead="보관해 둔 복구 코드와 새 비밀번호를 넣으세요. 재설정하면 새 복구 코드를 드립니다.">
      <form onSubmit={submitRecover} className="space-y-4">
        <div>
          <label htmlFor="recover-code" className={LABEL}>
            복구 코드
          </label>
          <input id="recover-code" className={`${FIELD} font-mono tracking-[0.08em]`} autoFocus autoComplete="off" spellCheck={false} value={code} onChange={(e) => setCode(formatRecoveryCode(e.target.value))} placeholder="XXXX-XXXX-XXXX-XXXX" />
        </div>
        <div>
          <PasswordField label="새 비밀번호" value={pw} onChange={setPw} autoComplete="new-password" />
          <PasswordRules pw={pw} />
        </div>
        <PasswordField label="새 비밀번호 확인" value={again} onChange={setAgain} autoComplete="new-password" />
        {again ? <PasswordRules pw={pw} again={again} /> : null}
        <FieldError text={error} />
        <button type="submit" className={`${MAIN_BUTTON} !mt-6`} disabled={busy || !ready}>
          재설정
        </button>
      </form>
      <button type="button" className={`${LINK_BUTTON} mt-5`} onClick={() => go({ kind: 'password', email: step.email, isDefaultAdmin: true })}>
        로그인으로 돌아가기
      </button>
    </AuthCard>
  );
}

function EmailLine({ email, onChange }: { email: string; onChange(): void }) {
  return (
    <p>
      <span className="font-medium text-gray-800">{email}</span>{' '}
      <button type="button" className={`${LINK_BUTTON} ml-1`} onClick={onChange}>
        이메일 바꾸기
      </button>
    </p>
  );
}

/** 승인 대기·사용 중지·5번 틀려 잠시 막힘(남은 시간을 세다가 0이 되면 [다시 시도]가 켜짐) */
function StatusCard({ step, onRetry, onBack }: { step: Extract<Step, { kind: 'status' }>; onRetry(): void; onBack(): void }) {
  const [now, setNow] = useState(() => Date.now());
  const left = step.until ? Math.max(0, Math.ceil((step.until - now) / 1000)) : 0;
  const counting = step.status === 'wait' && left > 0; // 0이 되면 타이머를 멈춥니다.
  useEffect(() => {
    if (!counting) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [counting]);
  const text = {
    pending: ['승인을 기다리고 있습니다', `${step.email}의 가입 신청을 관리자가 아직 승인하지 않았습니다. 승인되면 로그인할 수 있습니다.`],
    disabled: ['사용이 중지된 계정입니다', `${step.email} 계정은 쓸 수 없습니다. 관리자에게 문의하세요.`],
    wait: ['잠시 뒤에 다시 시도하세요', left > 0 ? '5번 틀려 잠시 막았습니다.' : '이제 다시 시도할 수 있습니다.'],
  }[step.status];
  return (
    <AuthCard
      title={text[0]}
      lead={
        <>
          <p role="status">{text[1]}</p>
          {/* 매초 바뀌는 남은 시간은 알림 영역 밖에 두어 화면 읽기 프로그램이 1초마다 다시 읽지 않게 합니다. */}
          {step.status === 'wait' && left > 0 ? <p>{`${Math.floor(left / 60)}분 ${left % 60}초 뒤에 다시 시도할 수 있습니다.`}</p> : null}
        </>
      }
    >
      {step.status === 'wait' ? (
        <button type="button" className={MAIN_BUTTON} disabled={left > 0} onClick={onRetry}>
          다시 시도
        </button>
      ) : null}
      <button type="button" className={`btn h-12 w-full rounded-lg text-base ${step.status === 'wait' ? 'mt-3' : ''}`} onClick={onBack}>
        처음으로
      </button>
    </AuthCard>
  );
}
