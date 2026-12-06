import { useState, type FormEvent } from 'react';
import { passwordOk } from '../../services/auth/password';
import { Modal } from '../shared/Modal';
import { FieldError, MAIN_BUTTON } from './AuthCard';
import { PasswordField } from './PasswordField';
import { PasswordRules } from './PasswordRules';

/** 머리글 [비밀번호 바꾸기]: 현재 비밀번호 확인 → 새 비밀번호(규칙 체크리스트). 로그인 화면과 같은 칸·단추를 씁니다. */
export function ChangePasswordModal({ open, onClose, change }: { open: boolean; onClose(): void; change(current: string, next: string): Promise<string | null> }) {
  const [current, setCurrent] = useState('');
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const close = () => {
    setCurrent('');
    setPw('');
    setAgain('');
    setError(null);
    setDone(false);
    onClose();
  };
  const ready = !!current && passwordOk(pw) && pw === again;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    const err = await change(current, pw);
    setBusy(false);
    if (err) {
      setError(err);
      setCurrent('');
    } else setDone(true);
  };
  return (
    <Modal open={open} onClose={close} title="비밀번호 바꾸기" widthClass="max-w-md">
      {done ? (
        <div className="space-y-5 pt-2">
          <p role="status" className="text-base text-gray-800">
            비밀번호를 바꿨습니다. 다음 로그인부터 새 비밀번호를 쓰세요.
          </p>
          <button type="button" className={MAIN_BUTTON} autoFocus onClick={close}>
            닫기
          </button>
        </div>
      ) : (
        <form onSubmit={(e) => void submit(e)} className="space-y-4 pt-2 text-gray-800">
          <PasswordField label="현재 비밀번호" value={current} onChange={setCurrent} autoFocus />
          <div>
            <PasswordField label="새 비밀번호" value={pw} onChange={setPw} autoComplete="new-password" />
            <PasswordRules pw={pw} />
          </div>
          <PasswordField label="새 비밀번호 확인" value={again} onChange={setAgain} autoComplete="new-password" />
          {again ? <PasswordRules pw={pw} again={again} /> : null}
          <FieldError text={error} />
          <div className="flex gap-2 pt-2">
            <button type="button" className="btn h-12 flex-1 rounded-lg text-base" onClick={close}>
              취소
            </button>
            <button type="submit" className={`${MAIN_BUTTON} flex-1`} disabled={busy || !ready}>
              바꾸기
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
