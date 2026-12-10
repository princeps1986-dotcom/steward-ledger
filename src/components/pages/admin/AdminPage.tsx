import { useState, type FormEvent } from 'react';
import { useAdminPage } from '../../../hooks/useAdminPage';
import { ROLES, ROLE_LABEL, type Role } from '../../../services/auth/roles';
import { formatDateTime } from '../../../services/domain/dates';
import type { UserEntry } from '../../../services/desktopBridge';
import { FieldError, MAIN_BUTTON } from '../../auth/AuthCard';
import { PasswordField } from '../../auth/PasswordField';
import { RecoveryCode } from '../../auth/RecoveryCode';
import { ConfirmFooter } from '../../shared/ConfirmFooter';
import { Modal } from '../../shared/Modal';
import { Notice } from '../../shared/Notice';
import { PeriodDeleteSection } from '../settings/PeriodDeleteSection';
import { CloudSection } from './CloudSection';

type Ask = { kind: 'reset' | 'remove' | 'reject'; email: string } | null;
const ASK_TEXT = {
  reset: {
    title: (e: string) => `${e}의 비밀번호를 초기화할까요?`,
    body: '초기화하면 일회용 초기화 코드가 나옵니다. 그 코드를 본인에게 직접 전해 주면, 로그인 화면에서 이메일을 넣고 코드와 새 비밀번호를 넣어 다시 만듭니다. 지금 비밀번호와 PIN은 바로 쓸 수 없게 됩니다.',
    confirm: '초기화',
  },
  remove: { title: (e: string) => `${e} 계정을 지울까요?`, body: '지운 계정은 되돌릴 수 없고, 다시 쓰려면 [가입하기]부터 해야 합니다. 그동안 입력한 헌금과 이력은 그대로 남습니다.', confirm: '삭제' },
  reject: { title: (e: string) => `${e}의 가입 신청을 거절할까요?`, body: '거절해도 같은 이메일로 다시 신청할 수 있습니다.', confirm: '거절' },
};

/** 관리자 전용 탭(PC앱): 가입 신청 승인, 계정·역할·비밀번호 초기화, 기본 관리자 복구 코드, 보고서 클라우드 연결, 기간 헌금 삭제. 기록은 [계정 기록] 메뉴에 있습니다. */
export function AdminPage() {
  const a = useAdminPage();
  const [myNewRole, setMyNewRole] = useState<Role | null>(null); // 본인 역할을 낮추기 전 확인(바꾸면 [관리] 탭이 바로 사라짐)
  const [ask, setAsk] = useState<Ask>(null);
  const [grant, setGrant] = useState<Record<string, Role>>({}); // 가입 신청마다 줄 역할(기본 열람)
  const [issued, setIssued] = useState<{ email: string; code: string } | null>(null); // 방금 만든 초기화 코드(창을 닫으면 다시 볼 수 없음)
  const meEntry = a.users.find((u) => u.email === a.me);

  const status = (u: UserEntry) => (u.disabled ? '사용 중지' : !u.hasPassword ? '비밀번호 만들기 전' : '사용 중');
  const confirmAsk = async () => {
    if (!ask) return;
    if (ask.kind === 'reset') {
      const code = await a.resetPassword(ask.email);
      if (code) setIssued({ email: ask.email, code });
    } else await a.remove(ask.email);
    setAsk(null);
  };

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <Notice message={a.error ? { kind: 'error', text: a.error } : null} />

      <section className="card space-y-3">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          가입 신청
          {a.requests.length ? <span className="rounded-full bg-red-600 px-2 py-0.5 text-xs font-semibold text-white">{a.requests.length}</span> : null}
        </h2>
        {a.requests.length === 0 ? (
          <p className="text-sm text-gray-500">승인을 기다리는 가입 신청이 없습니다.</p>
        ) : (
          <table className="w-full">
            <thead>
              <tr>
                <th className="th">이메일</th>
                <th className="th">신청일</th>
                <th className="th">줄 역할</th>
                <th className="th">
                  <span className="sr-only">승인·거절</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {a.requests.map((u) => (
                <tr key={u.email}>
                  <td className="td">{u.email}</td>
                  <td className="td whitespace-nowrap">{formatDateTime(u.addedAt)}</td>
                  <td className="td">
                    <select className="input" aria-label={`${u.email} 줄 역할`} value={grant[u.email] ?? (u.isDefaultAdmin ? 'admin' : 'viewer')} onChange={(e) => setGrant({ ...grant, [u.email]: e.target.value as Role })}>
                      {ROLES.map((r) => (
                        <option key={r} value={r}>
                          {ROLE_LABEL[r]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="td whitespace-nowrap text-right">
                    <button type="button" className="btn-primary" disabled={a.busy} onClick={() => void a.approve(u.email, grant[u.email] ?? (u.isDefaultAdmin ? 'admin' : 'viewer'))}>
                      승인
                    </button>{' '}
                    <button type="button" className="btn-danger-outline" disabled={a.busy} onClick={() => setAsk({ kind: 'reject', email: u.email })}>
                      거절
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="card space-y-3">
        <h2 className="text-base font-semibold">계정·역할</h2>
        <p className="text-sm text-gray-600">
          계정은 최대 10명, 관리자는 1~3명입니다. 기본 관리자는 다른 관리자가 내리거나 지울 수 없고(가입 신청이면 [관리]로만 승인), 마지막 관리자는 내리거나 중지할 수 없습니다. 비밀번호를 잊은 사람은 [비밀번호 초기화]를 누르면 다음 로그인 때 새로 만듭니다.
          백업 복원·전체 초기화는 [설정 정보]에서, 기간 헌금 삭제는 이 탭 아래에서 관리자만 할 수 있습니다.
        </p>
        {a.rebuiltAt ? (
          <div role="alert" className="space-y-2 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800">
            <p>
              {formatDateTime(a.rebuiltAt)}에 계정 목록이 새로 만들어졌습니다. 그 전부터 이 PC에는 헌금 데이터가 있었습니다. 관리자가 계정 목록을 복구한 것이 아니라면, 누군가
              계정 목록 파일(users.bin)을 지우고 관리자로 다시 들어왔을 수 있습니다. [계정 기록]과 [보고서]의 수정·삭제 이력에서 그 뒤의 작업을 확인하세요.
            </p>
            <button type="button" className="btn" disabled={a.busy} onClick={() => void a.ackRebuilt()}>
              확인했습니다
            </button>
          </div>
        ) : null}
        <table className="w-full">
          <thead>
            <tr>
              <th className="th">이메일</th>
              <th className="th">역할</th>
              <th className="th">상태</th>
              <th className="th">등록일</th>
              <th className="th">
                <span className="sr-only">관리</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {a.users.map((u) => {
              const self = u.email === a.me;
              const locked = u.isDefaultAdmin; // 기본 관리자: 중지·삭제 불가, 초기화는 비밀번호를 만들기 전에만(코드 주기), 역할은 관리로 올리기만 됨(내리기는 main이 거절)
              return (
                <tr key={u.email}>
                  <td className="td">
                    {u.email}
                    {u.isDefaultAdmin ? <span className="ml-1.5 rounded-full bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-700">기본 관리자</span> : null}
                    {self ? <span className="ml-1 text-xs text-gray-500">(나)</span> : null}
                  </td>
                  <td className="td">
                    <select
                      className="input w-auto"
                      aria-label={`${u.email} 역할`}
                      value={u.role}
                      disabled={a.busy || (locked && u.role === 'admin')}
                      onChange={(e) => {
                        const next = e.target.value as Role;
                        if (self && next !== 'admin') setMyNewRole(next);
                        else void a.setRole(u.email, next);
                      }}
                    >
                      {ROLES.map((r) => (
                        <option key={r} value={r}>
                          {ROLE_LABEL[r]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className={`td whitespace-nowrap ${u.disabled ? 'text-red-600' : !u.hasPassword ? 'text-amber-700' : ''}`}>{status(u)}</td>
                  <td className="td whitespace-nowrap">{formatDateTime(u.addedAt)}</td>
                  <td className="td whitespace-nowrap text-right">
                    {!self && !locked ? (
                      <span className="inline-flex gap-1">
                        <button type="button" className="btn" disabled={a.busy} onClick={() => setAsk({ kind: 'reset', email: u.email })}>
                          비밀번호 초기화
                        </button>
                        <button type="button" className={u.disabled ? 'btn' : 'btn-danger-outline'} disabled={a.busy} onClick={() => void a.setDisabled(u.email, !u.disabled)}>
                          {u.disabled ? '다시 사용' : '사용 중지'}
                        </button>
                        <button type="button" className="btn-danger-outline" disabled={a.busy} onClick={() => setAsk({ kind: 'remove', email: u.email })}>
                          삭제
                        </button>
                      </span>
                    ) : !self && locked && !u.hasPassword ? (
                      // 비밀번호를 아직 만들지 않은 기본 관리자(예전 목록): 초기화 코드를 줘야 들어옴
                      <button type="button" className="btn" disabled={a.busy} onClick={() => setAsk({ kind: 'reset', email: u.email })}>
                        비밀번호 초기화
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {meEntry?.isDefaultAdmin ? <RenewRecovery email={meEntry.email} renew={a.renewRecovery} /> : null}
      </section>

      <Modal
        open={ask !== null}
        onClose={() => setAsk(null)}
        title={ask ? ASK_TEXT[ask.kind].title(ask.email) : ''}
        footer={<ConfirmFooter onCancel={() => setAsk(null)} onConfirm={confirmAsk} confirmLabel={ask ? ASK_TEXT[ask.kind].confirm : ''} tone={ask?.kind === 'reset' ? 'primary' : 'danger'} busy={a.busy} />}
      >
        <p className="text-sm leading-relaxed text-gray-700">{ask ? ASK_TEXT[ask.kind].body : ''}</p>
      </Modal>

      <Modal
        open={issued !== null}
        onClose={() => setIssued(null)}
        title="초기화 코드"
        widthClass="max-w-md"
        footer={
          <button type="button" className="btn-primary" onClick={() => setIssued(null)}>
            닫기
          </button>
        }
      >
        <div className="space-y-3 text-sm leading-relaxed text-gray-700">
          <p>{issued?.email}에게 이 코드를 직접 전해 주세요(종이·문자). 로그인 화면에서 이메일을 넣으면 코드와 새 비밀번호를 넣는 칸이 나옵니다.</p>
          <p className="rounded-xl border-2 border-dashed border-blue-600 bg-blue-50 px-4 py-4 text-center font-mono text-2xl font-semibold tracking-[0.12em] text-gray-900">{issued?.code}</p>
          <p className="text-amber-800">이 창을 닫으면 코드를 다시 볼 수 없습니다. 잃어버리면 [비밀번호 초기화]를 다시 누르세요(예전 코드는 못 쓰게 됨).</p>
        </div>
      </Modal>

      <Modal
        open={myNewRole !== null}
        onClose={() => setMyNewRole(null)}
        title="내 역할을 바꿀까요?"
        footer={
          <ConfirmFooter
            onCancel={() => setMyNewRole(null)}
            onConfirm={async () => {
              if (myNewRole && a.me) await a.setRole(a.me, myNewRole);
              setMyNewRole(null);
            }}
            confirmLabel="바꾸기"
            tone="danger"
            busy={a.busy}
          />
        }
      >
        <p className="text-sm leading-relaxed text-gray-700">
          내 역할을 {myNewRole ? ROLE_LABEL[myNewRole] : ''}(으)로 바꾸면 바로 관리자 권한이 없어져 이 탭이 사라집니다. 다시 관리자가 되려면 다른 관리자가 바꿔 주어야 합니다.
        </p>
      </Modal>

      <CloudSection />
      <PeriodDeleteSection />
    </div>
  );
}

/** 기본 관리자 본인만: 복구 코드 새로 만들기(현재 비밀번호 확인 → 새 코드를 한 번만 보여 줌, 예전 코드는 못 씀) */
function RenewRecovery({ email, renew }: { email: string; renew(password: string): Promise<{ code: string } | { error: string }> }) {
  const [open, setOpen] = useState(false);
  const [pw, setPw] = useState('');
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const close = () => {
    setOpen(false);
    setPw('');
    setCode(null);
    setError(null);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const r = await renew(pw);
    setBusy(false);
    setPw('');
    if ('error' in r) setError(r.error);
    else setCode(r.code);
  };
  return (
    <div className="flex items-center justify-between gap-3 rounded border border-gray-200 bg-gray-50 p-3 text-sm">
      <p className="text-gray-600">복구 코드를 잃어버렸거나 다른 사람이 봤다면 새로 만드세요. 예전 코드는 바로 쓸 수 없게 됩니다.</p>
      <button type="button" className="btn shrink-0" onClick={() => setOpen(true)}>
        복구 코드 새로 만들기
      </button>
      <Modal open={open} onClose={close} title={code ? '새 복구 코드' : '복구 코드 새로 만들기'} widthClass="max-w-md">
        {code ? (
          <div className="pt-2">
            <RecoveryCode email={email} code={code} onDone={close} />
          </div>
        ) : (
          <form onSubmit={(e) => void submit(e)} className="space-y-4 pt-2">
            <PasswordField label="현재 비밀번호" value={pw} onChange={setPw} autoFocus />
            <FieldError text={error} />
            <button type="submit" className={MAIN_BUTTON} disabled={busy || !pw}>
              새로 만들기
            </button>
          </form>
        )}
      </Modal>
    </div>
  );
}
