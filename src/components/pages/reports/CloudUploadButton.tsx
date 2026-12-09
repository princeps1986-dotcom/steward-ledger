import type { useCloudUpload } from '../../../hooks/useCloudUpload';
import { ConfirmFooter } from '../../shared/ConfirmFooter';
import { Modal } from '../../shared/Modal';

type Props = { c: ReturnType<typeof useCloudUpload> };

/** 종합 보고서의 [클라우드에 저장] 단추·올림 표시·확인 창(PC앱, 주별·월별). 상태와 동작은 useCloudUpload.ts */
export function CloudUploadButton({ c }: Props) {
  if (!c.visible) return null;
  return (
    <>
      {/* 줄이 아래 맞춤(items-end)이라 표시 글자를 단추와 한 묶음으로 세로 가운데에 둡니다. */}
      <div className="flex items-center gap-2">
        <button className="btn" onClick={c.openConfirm} disabled={c.disabled}>
          클라우드에 저장
        </button>
        {c.mark === 'uploaded' ? <span className="text-xs text-emerald-700">올림</span> : null}
        {c.mark === 'changed' ? <span className="text-xs font-semibold text-amber-700">올린 뒤 바뀜</span> : null}
      </div>
      <Modal
        open={c.confirmOpen}
        onClose={c.closeConfirm}
        title="클라우드에 저장"
        footer={<ConfirmFooter onCancel={c.closeConfirm} onConfirm={c.upload} confirmLabel={c.busy ? '저장하는 중…' : '저장'} busy={c.busy} autoFocus />}
      >
        <div className="space-y-2 text-sm">
          <p>
            <b>
              {c.label} {c.kindLabel} 보고서
            </b>
            의 헌금 집계(모든 헌금 종류, 성도 이름과 동명이인 구분용 연락처 뒷4자리 포함)를 클라우드에 저장합니다. 같은 기간은 덮어씁니다.
          </p>
          <p className="text-gray-600">화면에서 숨긴 헌금 종류와 비활성 성도도 함께 올라갑니다.</p>
          {c.firstTime ? (
            <p className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800">
              처음 올리기 전에 확인하세요: 보고서는 이 PC 밖(클라우드)으로 나갑니다. 열람은 교회가 허용한 이메일로 로그인한 사람만 할 수 있습니다.
            </p>
          ) : null}
        </div>
      </Modal>
    </>
  );
}
