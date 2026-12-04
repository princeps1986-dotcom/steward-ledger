import type { PageKey } from '../../../hooks/useAppShell';
import { useSettings } from '../../../contexts/SettingsContext';
import { useDemoActive } from '../../../services/demo/demoState';
import { Modal } from '../../shared/Modal';
import { Notice } from '../../shared/Notice';

/** 영수증 발급 창(한 장·일괄) 위쪽의 공통 경고: 시연 데이터, 마감하지 않은 연도 */
export function ReceiptNotices({ year }: { year: string }) {
  const { lockedYears } = useSettings();
  const demoActive = useDemoActive();
  return (
    <>
      {demoActive ? <Notice message={{ kind: 'error', text: '시연 데이터가 있어 시험용으로만 인쇄됩니다. 영수증 전체에 "시연용 · 효력 없음"이 크게 찍힙니다.' }} /> : null}
      {!lockedYears.includes(year) ? <Notice message={{ kind: 'error', text: `${year}년은 아직 마감하지 않은 연도입니다. 발급 뒤 헌금을 고치면 영수증과 장부가 달라집니다.` }} /> : null}
    </>
  );
}

/** 교회 정보가 빠졌을 때 인쇄 전에 묻는 창: [헌금 종류로 이동] / [빈칸으로 인쇄(종이에 직접 적기)] */
export function MissingChurchModal({ open, missing, onClose, onPrint, onNavigate }: { open: boolean; missing: string[]; onClose(): void; onPrint(): void; onNavigate?(page: PageKey): void }) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="교회 정보가 비어 있습니다"
      footer={
        <>
          {onNavigate ? (
            <button className="btn" onClick={() => onNavigate('offerings')}>
              헌금 종류로 이동
            </button>
          ) : null}
          <button className="btn-primary" onClick={onPrint}>
            빈칸으로 인쇄(종이에 직접 적기)
          </button>
        </>
      }
    >
      <p className="text-sm">
        교회 정보 중 <b>{missing.join(', ')}</b>이(가) 비어 있습니다. 헌금 종류 화면에서 먼저 입력하세요.
      </p>
    </Modal>
  );
}

/** 체크 켜고 끄기: 집합에 있으면 빼고 없으면 넣은 새 집합(헌금 종류·대상 체크) */
export function flip(cur: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(cur);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}
