import type { ChurchInfo } from '../../../contexts/types';
import { useChurchInfoForm, type SealKey } from '../../../hooks/useChurchInfoForm';
import { formatRegistrationNo, isValidRegistrationNo } from '../../../services/domain/receipt';
import { Notice } from '../../shared/Notice';

// 첫 줄은 단체명·고유번호·담임목사 성명(열 너비는 격자에서 정함), 소재지·근거법령은 그 세 칸을 합친 너비
const FIELDS: { key: keyof ChurchInfo; label: string; span?: string }[] = [
  { key: 'name', label: '단체명' },
  { key: 'registrationNo', label: '사업자등록번호(고유번호)' },
  { key: 'pastorName', label: '담임목사 성명' },
  { key: 'address', label: '소재지', span: 'col-span-3' },
  { key: 'legalBasis', label: '기부금공제대상 공익법인등 근거법령', span: 'col-span-3' },
];

const SEALS: { key: SealKey; label: string }[] = [
  { key: 'sealImage', label: '교회 직인' },
  { key: 'pastorSealImage', label: '담임목사 도장' },
];

/** 헌금 종류 화면: 기부금영수증에 찍을 교회 정보와 도장 이미지 */
export function ChurchInfoSection() {
  const c = useChurchInfoForm();
  return (
    <section className="card space-y-3">
      <h3 className="font-semibold">
        기부금영수증 교회 정보 <span className="ml-1 text-xs font-normal text-gray-500">[저장]을 눌러야 적용됩니다</span>
      </h3>
      <Notice message={c.message} />
      <div className="grid max-w-[40rem] grid-cols-[17.5rem_11.5rem_minmax(0,1fr)] gap-3">
        {FIELDS.map((f) => (
          <label key={f.key} className={`block ${f.span ?? ''}`}>
            <span className="label">{f.label}</span>
            {f.key === 'registrationNo' ? (
              <>
                <input className="input" inputMode="numeric" placeholder="000-00-00000" value={c.draft.registrationNo} onChange={(e) => c.set('registrationNo', formatRegistrationNo(e.target.value))} autoComplete="off" />
                {/* 저장은 막지 않고 알리기만 합니다(번호 체계가 바뀌어도 입력할 수 있게). */}
                {c.draft.registrationNo && !isValidRegistrationNo(c.draft.registrationNo) ? <span className="mt-1 block text-xs text-amber-700" title="10자리가 아니거나 마지막 검증 숫자가 맞지 않습니다">번호를 다시 확인하세요</span> : null}
              </>
            ) : (
              <input className="input" value={(c.draft[f.key] as string) ?? ''} onChange={(e) => c.set(f.key, e.target.value)} autoComplete="off" />
            )}
          </label>
        ))}
      </div>
      <p className="text-xs text-gray-500">
        ※ 근거법령 기본값(마목)은 교단 유지재단 등에 소속된 교회 기준입니다. 소속이 없는 교회는 교단·세무서에 확인해 고치세요.
      </p>
      <div className="flex flex-wrap gap-6">
        {SEALS.map((s) => (
          <div key={s.key} className="space-y-1">
            <span className="label">{s.label}</span>
            <div className="flex h-24 w-24 items-center justify-center rounded border border-dashed border-gray-300 bg-white">
              {c.draft[s.key] ? <img src={c.draft[s.key]} alt={`${s.label} 미리보기`} className="max-h-full max-w-full" /> : <span className="text-xs text-gray-400">없음</span>}
            </div>
            <div className="flex gap-2">
              <label className="btn cursor-pointer px-2 py-1 text-xs">
                이미지 등록
                <input type="file" accept="image/png,image/jpeg" className="hidden" onChange={(e) => void c.pickSeal(s.key, e)} />
              </label>
              <button type="button" className="btn px-2 py-1 text-xs" disabled={!c.draft[s.key]} onClick={() => c.set(s.key, undefined)}>
                삭제
              </button>
            </div>
          </div>
        ))}
      </div>
      <p className="text-xs text-gray-500">
        ※ 배경이 투명한 PNG를 권합니다. 도장을 등록하면 관리자·재정담당 누구나 날인된 영수증을 인쇄할 수 있습니다. 교회 정보는 백업 파일에 들어가지 않으니 새 PC에서는 다시 입력하세요.
      </p>
      <div className="flex items-center gap-3">
        <button className="btn-primary" onClick={() => void c.save()} disabled={!c.dirty}>
          저장
        </button>
        <button className="btn" onClick={c.cancel} disabled={!c.dirty}>
          입력 취소
        </button>
        {c.dirty ? <span className="text-sm text-amber-700">저장하지 않은 변경이 있습니다.</span> : null}
      </div>
    </section>
  );
}
