import { useMemo, useState } from 'react';
import type { PageKey } from '../../../hooks/useAppShell';
import type { ReportFilters } from '../../../hooks/useReportFilters';
import type { usePersonalReport } from '../../../hooks/usePersonalReport';
import { useSettings } from '../../../contexts/SettingsContext';
import { desktop } from '../../../services/desktopBridge';
import { formatWon } from '../../../services/domain/amount';
import { todayString } from '../../../services/domain/dates';
import { missingChurchFields, receiptBlockReason, receiptLines, receiptTotals } from '../../../services/domain/receipt';
import { useDemoActive } from '../../../services/demo/demoState';
import { ConfirmFooter } from '../../shared/ConfirmFooter';
import { Modal } from '../../shared/Modal';
import { Notice } from '../../shared/Notice';
import { ReceiptSheet } from './ReceiptSheet';

interface Props {
  r: ReturnType<typeof usePersonalReport>;
  f: ReportFilters;
  onClose(): void;
  onNavigate?(page: PageKey): void;
}

/**
 * 기부금영수증 발급 창. 일련번호·주민등록번호·주소·발급일은 이 창의 상태에만 두고 어디에도 저장하지 않습니다
 * (창을 닫으면 컴포넌트와 함께 사라짐).
 */
export function ReceiptModal({ r, f, onClose, onNavigate }: Props) {
  const church = useSettings().churchInfo;
  const lockedYears = useSettings().lockedYears;
  const demoActive = useDemoActive();
  const [serial, setSerial] = useState('');
  const [rrn, setRrn] = useState('');
  const [address, setAddress] = useState('');
  const [issueDate, setIssueDate] = useState(todayString);
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const [confirmed, setConfirmed] = useState(false);
  const [askMissing, setAskMissing] = useState(false);
  const [message, setMessage] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const family = r.mode === 'FAMILY';
  const donations = useMemo(() => r.rows.map((x) => x.donation), [r.rows]);
  const totals = useMemo(() => receiptTotals(donations, excluded), [donations, excluded]);
  const lines = useMemo(() => receiptLines(r.byType, excluded), [r.byType, excluded]);
  const missing = missingChurchFields(church);

  const blocked = receiptBlockReason({ loading: r.loading, failed: r.failed, family, currentBasis: f.basis === 'CURRENT', donorName: r.donorName, total: totals.total, confirmed });

  const toggle = (id: string) =>
    setExcluded((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const print = async () => {
    setAskMissing(false);
    const d = desktop();
    if (!d) {
      window.print(); // 브라우저 인쇄 창이 닫힐 때까지 기다립니다.
      onClose();
      return;
    }
    setBusy(true);
    let saved = false;
    try {
      // 성도 이름에 파일 이름으로 못 쓰는 문자(/ : 등)가 있으면 main이 거절하므로 _로 바꿉니다.
      saved = await d.savePdf(`${demoActive ? '시연용_' : ''}기부금영수증_${f.year}_${r.donorName.replace(/[\\/:*?"<>|]/g, '_')}.pdf`);
    } catch (err) {
      setMessage({ kind: 'error', text: `PDF 저장 실패: ${(err as Error).message}` });
    } finally {
      setBusy(false);
    }
    // 저장하면 창을 닫아 입력한 주민등록번호도 지웁니다(완료 안내·[파일 열기]는 보고서 화면에 뜸). 저장 창에서 취소하면 그대로 둡니다.
    if (saved) onClose();
  };
  const onPrint = () => (missing.length ? setAskMissing(true) : void print());

  return (
    <>
      <Modal
        open
        onClose={onClose}
        title={`기부금영수증 발급 · ${f.year}년`}
        description="일련번호·주민등록번호·주소·발급일은 저장하지 않습니다. 창을 닫으면 지워집니다."
        widthClass="max-w-2xl"
        footer={<ConfirmFooter onCancel={onClose} onConfirm={onPrint} confirmLabel="인쇄·PDF" cancelLabel="닫기" busy={busy} confirmDisabled={!!blocked} />}
      >
        <div className="space-y-4 text-sm">
          <Notice message={message} />
          {demoActive ? <Notice message={{ kind: 'error', text: '시연 데이터가 있어 시험용으로만 인쇄됩니다. 영수증 전체에 "시연용 · 효력 없음"이 크게 찍힙니다.' }} /> : null}
          {!lockedYears.includes(f.year) ? <Notice message={{ kind: 'error', text: `${f.year}년은 아직 마감하지 않은 연도입니다. 발급 뒤 헌금을 고치면 영수증과 장부가 달라집니다.` }} /> : null}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <span className="label">기부자 성명{family ? ' (현재 대표자)' : ''}</span>
              <div className="input bg-gray-50">{r.donorName || '—'}</div>
            </div>
            <label className="block">
              <span className="label">일련번호 (비우면 빈칸으로 인쇄)</span>
              <input className="input" value={serial} onChange={(e) => setSerial(e.target.value)} autoComplete="off" />
            </label>
            <label className="block">
              <span className="label">주민등록번호 (비우면 빈칸으로 인쇄)</span>
              <input className="input" value={rrn} onChange={(e) => setRrn(e.target.value)} autoComplete="off" spellCheck={false} />
            </label>
            <label className="block">
              <span className="label">발급일</span>
              <input type="date" className="input" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />
            </label>
            <label className="col-span-2 block">
              <span className="label">주소 (비우면 빈칸으로 인쇄)</span>
              <input className="input" value={address} onChange={(e) => setAddress(e.target.value)} autoComplete="off" />
            </label>
          </div>

          <fieldset>
            <legend className="label">포함할 헌금 종류</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {r.byType.map((t) => (
                <label key={t.id} className="flex items-center gap-1.5">
                  <input type="checkbox" checked={!excluded.has(t.id)} onChange={() => toggle(t.id)} />
                  {t.name} <span className="text-gray-500">{formatWon(t.amount)}</span>
                </label>
              ))}
            </div>
            <p className="mt-2 font-semibold">
              영수증 금액 <span className="text-blue-700">{formatWon(totals.total)}</span>
            </p>
          </fieldset>

          {family ? (
            <div className="space-y-2 rounded border border-amber-300 bg-amber-50 p-3">
              <p className="font-semibold">대표자 명의로 합산되는 성도별 금액</p>
              <ul className="list-inside list-disc">
                {totals.byMember.map((m) => (
                  <li key={m.memberId ?? m.name}>
                    {m.name} {formatWon(m.amount)}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-amber-800">실제 기부자와 영수증 명의가 다르면 사실과 다른 발급이 될 수 있습니다. 세무서에 확인하세요.</p>
              <label className="flex items-center gap-1.5 font-semibold">
                <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                실제 기부자와 공제 대상 여부를 확인했습니다
              </label>
            </div>
          ) : null}

          {blocked ? <p className="text-amber-700">{blocked}</p> : null}
          <p className="text-xs text-gray-500">※ 전자기부금영수증을 이미 발급했으면 중복 발급하지 마세요. PDF로 저장하면 주민등록번호가 파일에 남습니다.</p>
        </div>
      </Modal>

      <Modal
        open={askMissing}
        onClose={() => setAskMissing(false)}
        title="교회 정보가 비어 있습니다"
        footer={
          <>
            {onNavigate ? (
              <button className="btn" onClick={() => onNavigate('offerings')}>
                헌금 종류로 이동
              </button>
            ) : null}
            <button className="btn-primary" onClick={() => void print()}>
              빈칸으로 인쇄(종이에 직접 적기)
            </button>
          </>
        }
      >
        <p className="text-sm">
          교회 정보 중 <b>{missing.join(', ')}</b>이(가) 비어 있습니다. 헌금 종류 화면에서 먼저 입력하세요.
        </p>
      </Modal>

      <ReceiptSheet d={{ serial, donorName: r.donorName, rrn, address, year: f.year, lines, total: totals.total, issueDate, church: church ?? {}, demo: demoActive }} />
    </>
  );
}
