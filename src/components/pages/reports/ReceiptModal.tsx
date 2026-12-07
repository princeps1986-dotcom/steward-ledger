import { useMemo, useState } from 'react';
import type { PageKey } from '../../../hooks/useAppShell';
import type { ReportFilters } from '../../../hooks/useReportFilters';
import type { usePersonalReport } from '../../../hooks/usePersonalReport';
import { useSettings } from '../../../contexts/SettingsContext';
import { desktop } from '../../../services/desktopBridge';
import { formatWon } from '../../../services/domain/amount';
import { todayString } from '../../../services/domain/dates';
import { filePart, missingChurchFields, receiptBlockReason, receiptLines, receiptTotals } from '../../../services/domain/receipt';
import { useDemoActive } from '../../../services/demo/demoState';
import { Modal } from '../../shared/Modal';
import { Notice } from '../../shared/Notice';
import { ReceiptSheet } from './ReceiptSheet';
import { flip, MissingChurchModal, ReceiptNotices } from './ReceiptCommon';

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
  const demoActive = useDemoActive();
  const [serial, setSerial] = useState('');
  const [rrn, setRrn] = useState('');
  const [address, setAddress] = useState('');
  const [issueDate, setIssueDate] = useState(todayString);
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const [confirmed, setConfirmed] = useState(false);
  const [askMissing, setAskMissing] = useState<null | 'print' | 'pdf'>(null);
  const [message, setMessage] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const family = r.mode === 'FAMILY';
  const donations = useMemo(() => r.rows.map((x) => x.donation), [r.rows]);
  const totals = useMemo(() => receiptTotals(donations, excluded), [donations, excluded]);
  const lines = useMemo(() => receiptLines(r.byType, excluded), [r.byType, excluded]);
  const missing = missingChurchFields(church);

  const blocked = receiptBlockReason({ loading: r.loading, failed: r.failed, family, currentBasis: f.basis === 'CURRENT', donorName: r.donorName, total: totals.total, confirmed });

  const toggle = (id: string) => setExcluded((cur) => flip(cur, id));

  const isDesktop = !!desktop();

  // 인쇄: 인쇄 창이 닫혔다는 알림을 받고 창을 닫아 입력한 주민등록번호를 지웁니다(window.print()가 멈춘다고 기대하지 않음).
  const print = () => {
    window.addEventListener('afterprint', onClose, { once: true });
    window.print();
  };

  // PDF 저장: PC 앱은 저장 위치를 고르게 하고 저장하면 창을 닫습니다. 브라우저는 인쇄 창을 열어 대상에서 'PDF로 저장'을 고르게 합니다.
  const savePdf = async () => {
    const d = desktop();
    if (!d) return print();
    setBusy(true);
    let saved = false;
    try {
      // 성도 이름에 파일 이름으로 못 쓰는 문자(/ : 등·줄바꿈 같은 제어문자)가 있으면 main이 거절하므로 _로 바꿉니다(일괄 발급과 같은 규칙).
      saved = await d.savePdf(`${demoActive ? '시연용_' : ''}기부금영수증_${f.year}_${filePart(r.donorName)}.pdf`);
    } catch (err) {
      setMessage({ kind: 'error', text: `PDF 저장 실패: ${(err as Error).message}` });
    } finally {
      setBusy(false);
    }
    // 저장하면 창을 닫아 입력한 주민등록번호도 지웁니다(완료 안내·[파일 열기]는 보고서 화면에 뜸). 저장 창에서 취소하면 그대로 둡니다.
    if (saved) onClose();
  };
  const run = (what: 'print' | 'pdf') => {
    setAskMissing(null);
    if (what === 'print') print();
    else void savePdf();
  };
  const onAction = (what: 'print' | 'pdf') => (missing.length ? setAskMissing(what) : run(what));

  return (
    <>
      <Modal
        open
        onClose={onClose}
        title={`기부금영수증 발급 · ${f.year}년`}
        description="일련번호·주민등록번호·주소·발급일은 저장하지 않습니다. 창을 닫으면 지워집니다."
        widthClass="max-w-2xl"
        footer={
          <>
            <button className="btn" onClick={onClose} disabled={busy}>
              닫기
            </button>
            <button className="btn-accent" onClick={() => onAction('print')} disabled={busy || !!blocked}>
              인쇄
            </button>
            <button className="btn-primary" onClick={() => onAction('pdf')} disabled={busy || !!blocked}>
              PDF 저장
            </button>
          </>
        }
      >
        <div className="space-y-4 text-sm">
          <Notice message={message} />
          <ReceiptNotices year={f.year} />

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
          <p className="text-xs text-gray-500">※ 전자기부금영수증을 이미 발급했으면 중복 발급하지 마세요. PDF로 저장하면 주민등록번호가 파일에 남습니다.{isDesktop ? '' : " 브라우저에서는 [PDF 저장]을 누른 뒤 인쇄 창의 대상(프린터)에서 'PDF로 저장'을 고르세요."}</p>
        </div>
      </Modal>

      <MissingChurchModal open={askMissing !== null} missing={missing} onClose={() => setAskMissing(null)} onPrint={() => askMissing && run(askMissing)} onNavigate={onNavigate} />

      <ReceiptSheet d={{ serial, donorName: r.donorName, rrn, address, year: f.year, lines, total: totals.total, issueDate, church: church ?? {}, demo: demoActive }} />
    </>
  );
}
