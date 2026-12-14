import type { ReactNode } from 'react';
import { useExclusive } from '../../hooks/exclusive';

interface Props {
  onCancel(): void;
  onConfirm(): unknown;
  confirmLabel: ReactNode;
  cancelLabel?: string;
  tone?: 'primary' | 'danger';
  /** 작업 중이면 [취소]도 막습니다. */
  busy?: boolean;
  confirmDisabled?: boolean;
  autoFocus?: boolean;
}

/** 확인 창 아래쪽의 [취소]·[확인] 단추 한 쌍 (Modal의 footer로 씁니다) */
export function ConfirmFooter({ onCancel, onConfirm, confirmLabel, cancelLabel = '취소', tone = 'primary', busy = false, confirmDisabled = false, autoFocus = false }: Props) {
  // [확인]이 돌려준 작업이 끝날 때까지 다시 누른 것은 무시합니다(창이 작업 뒤에 닫히는 경우에도 두 번 실행되지 않게).
  const once = useExclusive();
  return (
    <>
      <button className="btn" onClick={onCancel} disabled={busy}>
        {cancelLabel}
      </button>
      <button className={tone === 'danger' ? 'btn-danger' : 'btn-primary'} autoFocus={autoFocus} onClick={() => void once(async () => {
          await onConfirm();
        })} disabled={busy || confirmDisabled}>
        {confirmLabel}
      </button>
    </>
  );
}
