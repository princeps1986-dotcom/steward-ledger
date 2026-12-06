import { useState } from 'react';
import { createPortal } from 'react-dom';
import { formatPrintStamp } from '../../services/domain/dates';
import { MAIN_BUTTON } from './AuthCard';

/** 인쇄할 때만 보이는 종이(index.css의 body.print-recovery 규칙): 다른 화면은 숨기고 이 코드만 찍습니다. */
function printCode() {
  const done = () => {
    document.body.classList.remove('print-recovery');
    window.removeEventListener('afterprint', done);
  };
  document.body.classList.add('print-recovery');
  window.addEventListener('afterprint', done);
  window.print();
}

/**
 * 기본 관리자 복구 코드를 한 번만 보여 줍니다. [적어 두었습니다]를 체크해야 [계속]이 켜집니다.
 * 코드는 main이 해시만 저장하므로 이 화면을 지나면 다시 볼 수 없습니다.
 */
export function RecoveryCode({ email, code, onDone }: { email: string; code: string; onDone(): void }) {
  const [kept, setKept] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const copy = () =>
    navigator.clipboard.writeText(code).then(
      () => setCopied('복사했습니다. 종이에 적거나 인쇄해 두세요.'),
      () => setCopied('복사하지 못했습니다. 종이에 직접 적어 두세요.'),
    );
  return (
    <div className="space-y-5">
      <p className="rounded-xl border-2 border-dashed border-blue-600 bg-blue-50 px-4 py-5 text-center font-mono text-[1.65rem] font-semibold tracking-[0.12em] text-gray-900" aria-label={`복구 코드 ${code.split('').join(' ')}`}>
        {code}
      </p>
      <div className="flex gap-2">
        <button type="button" className="btn h-11 flex-1" onClick={printCode}>
          인쇄
        </button>
        <button type="button" className="btn h-11 flex-1" onClick={() => void copy()}>
          복사
        </button>
      </div>
      {copied ? (
        <p role="status" className="text-sm text-gray-600">
          {copied}
        </p>
      ) : null}
      <p className="text-sm leading-relaxed text-amber-800">이 코드는 다시 볼 수 없습니다. 인쇄해 교회 금고 같은 안전한 곳에 보관하세요. 새로 만들면 이전 코드는 쓸 수 없습니다.</p>
      <label className="flex cursor-pointer items-center gap-2.5 text-base text-gray-800">
        <input type="checkbox" className="h-5 w-5" checked={kept} onChange={(e) => setKept(e.target.checked)} />
        적어 두었습니다
      </label>
      <button type="button" className={MAIN_BUTTON} disabled={!kept} onClick={onDone}>
        계속
      </button>
      {createPortal(
        <div className="recovery-print-sheet" aria-hidden="true">
          <h1>청지기 장부 기본 관리자 복구 코드</h1>
          <p>계정: {email}</p>
          <p className="code">{code}</p>
          <p>만든 때: {formatPrintStamp(new Date())}</p>
          <p>비밀번호를 잊었을 때 로그인 화면의 [복구 코드로 재설정]에서 씁니다. 다른 사람이 보지 않는 곳에 보관하세요.</p>
        </div>,
        document.body,
      )}
    </div>
  );
}
