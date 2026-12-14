import { useEffect, useState, type ChangeEvent, type ComponentType, type ReactNode } from 'react';
import { Modal } from './Modal';

type BodyProps = { onClose(): void; onBusy(busy: boolean): void };

/** CSV·붙여넣기 불러오기 창(성도 명단·일별 헌금)의 바깥 틀. 저장하는 동안에는 Esc·바깥 클릭으로 닫히지 않게 합니다(끝난 뒤 '○건 저장' 안내를 보도록). */
export function ImportModal({ open, onClose, title, Body }: { open: boolean; onClose(): void; title: string; Body: ComponentType<BodyProps> }) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal open={open} onClose={busy ? () => undefined : onClose} title={title} widthClass="max-w-5xl">
      {open ? <Body onClose={onClose} onBusy={setBusy} /> : null}
    </Modal>
  );
}

interface SourceState {
  busy: boolean;
  fileName: string;
  error: string | null;
  onFile(e: ChangeEvent<HTMLInputElement>): Promise<void>;
  onPaste(text: string): Promise<void> | void;
  downloadTemplate(): void;
}

/** 불러올 표 고르기: [파일 선택]·[양식 다운로드]·붙여넣기 칸·컬럼 안내(children)·오류. 저장 중인지 바깥 틀(ImportModal)에 알립니다. */
export function ImportSource({ im, onBusy, pasteLabel, pastePlaceholder, children }: { im: SourceState; onBusy(busy: boolean): void; pasteLabel: string; pastePlaceholder: string; children: ReactNode }) {
  useEffect(() => {
    onBusy(im.busy);
    return () => onBusy(false);
  }, [im.busy, onBusy]);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <label className={`btn ${im.busy ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`}>
          파일 선택 (.csv)
          <input type="file" accept=".csv" className="hidden" disabled={im.busy} onChange={(e) => void im.onFile(e)} />
        </label>
        <button className="btn" onClick={im.downloadTemplate}>
          양식 다운로드
        </button>
        <span className="text-sm text-gray-600">{im.fileName}</span>
      </div>
      <textarea
        className="w-full resize-none rounded border border-dashed px-3 py-2 text-sm"
        rows={1}
        readOnly
        disabled={im.busy}
        value=""
        aria-label={pasteLabel}
        placeholder={pastePlaceholder}
        onPaste={(e) => {
          e.preventDefault();
          void im.onPaste(e.clipboardData.getData('text/plain'));
        }}
      />
      <p className="text-xs text-gray-500">{children}</p>
      {im.error ? <p className="text-sm text-red-600">{im.error}</p> : null}
    </>
  );
}
