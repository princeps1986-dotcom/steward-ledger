import { createPortal } from 'react-dom';
import type { ChurchInfo } from '../../../contexts/types';
import { formatNumber } from '../../../services/domain/amount';
import { RECEIPT_FORM_HEADER, RECEIPT_ISSUE_TEXT, RECEIPT_REQUEST_TEXT, RELIGIOUS_DONATION_CODE, receiptPeriod, type ReceiptLine } from '../../../services/domain/receipt';

export interface ReceiptData {
  serial: string;
  donorName: string;
  rrn: string;
  address: string;
  year: string;
  /** 헌금 종류별 줄(최대 MAX_RECEIPT_LINES) */
  lines: ReceiptLine[];
  total: number;
  /** yyyy-MM-dd */
  issueDate: string;
  church: Partial<ChurchInfo>;
  /** 시연 데이터로 만든 시험용 출력: 위쪽 띠와 대각선 큰 글씨로 효력 없음을 표시 */
  demo?: boolean;
}

// 영수증이 열려 있는 동안만 들어가는 인쇄 규칙: 영수증만 A4 세로로 인쇄하고 앱 화면(#root)·창은 숨깁니다.
// 뒤에 들어간 @page가 index.css의 가로 규칙보다 우선합니다.
const PRINT_RULES = '@media print { @page { size: A4 portrait; margin: 0; } body > *:not(.receipt-print) { display: none !important; } .receipt-print { display: block !important; } }';

const dateLabel = (ymd: string): string => (ymd ? `${ymd.slice(0, 4)}년 ${Number(ymd.slice(5, 7))}월 ${Number(ymd.slice(8, 10))}일` : '년      월      일');

function Cell({ label, value, colSpan, rowSpan }: { label: string; value?: string; colSpan?: number; rowSpan?: number }) {
  return (
    <td colSpan={colSpan} rowSpan={rowSpan}>
      <div className="rc-label">{label}</div>
      <div className="rc-val">{value}</div>
    </td>
  );
}

function SignLine({ role, name, seal, big = false }: { role: string; name?: string; seal?: string; big?: boolean }) {
  return (
    <div className="rc-signline">
      <span className="rc-role">{role}</span>
      <span className="rc-name">{name}</span>
      <span className="rc-sign">
        (서명 또는 인)
        {seal ? <img src={seal} alt="" className={big ? 'rc-seal rc-seal-church' : 'rc-seal rc-seal-pastor'} /> : null}
      </span>
    </div>
  );
}

/** 「법인세법 시행규칙」 별지 제63호의3서식 앞쪽. 화면에는 보이지 않고 인쇄할 때만 나옵니다. */
export function ReceiptSheet({ d }: { d: ReceiptData }) {
  const c = d.church;
  return createPortal(
    <div className="receipt-print">
      <style>{PRINT_RULES}</style>
      <div className="receipt-sheet">
        {d.demo ? (
          <>
            <div className="rc-demo-banner">시연용 시험 출력물 · 가상 데이터 · 기부금영수증으로 사용할 수 없습니다</div>
            <div className="rc-demo-mark" aria-hidden="true">
              시연용 · 효력 없음
            </div>
          </>
        ) : null}
        <div className="rc-form">{RECEIPT_FORM_HEADER}</div>
        <div className="rc-head">
          <table className="rc-serial">
            <tbody>
              <tr>
                <td>일련번호</td>
                <td>{d.serial}</td>
              </tr>
            </tbody>
          </table>
          <h1>기 부 금 영 수 증</h1>
        </div>

        <h4>❶ 기부자</h4>
        <table>
          <tbody>
            <tr>
              <Cell label="성명(법인명)" value={d.donorName} />
              <Cell label="주민등록번호(사업자등록번호)" value={d.rrn} />
            </tr>
            <tr>
              <Cell label="주소(소재지)" value={d.address} colSpan={2} />
            </tr>
          </tbody>
        </table>

        <h4>❷ 기부금 단체</h4>
        <table>
          <tbody>
            <tr>
              <Cell label="단 체 명" value={c.name} />
              <Cell label="사업자등록번호(고유번호)" value={c.registrationNo} />
            </tr>
            <tr>
              <Cell label="(지 점 명*)" />
              <Cell label="(지점 사업자등록번호 등)" />
            </tr>
            <tr>
              <Cell label="소 재 지" value={c.address} />
              <Cell label="기부금공제대상 공익법인등 근거법령" value={c.legalBasis} rowSpan={2} />
            </tr>
            <tr>
              <Cell label="(지점 소재지)" />
            </tr>
            <tr>
              <td colSpan={2} className="rc-note">
                * 기부금 단체의 지점(분사무소)이 기부받은 경우, 지점명 등을 추가로 기재할 수 있습니다.
              </td>
            </tr>
          </tbody>
        </table>

        <h4>❸ 기부금 모집처(언론기관 등)</h4>
        <table>
          <tbody>
            <tr>
              <Cell label="단 체 명" />
              <Cell label="사업자등록번호" />
            </tr>
            <tr>
              <Cell label="소 재 지" colSpan={2} />
            </tr>
          </tbody>
        </table>

        <h4>❹ 기부내용</h4>
        <table className="rc-items">
          <colgroup>
            {['7%', '14%', '25%', '16%', '8%', '11%', '19%'].map((w, i) => (
              <col key={i} style={{ width: w }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th rowSpan={2}>코 드</th>
              <th rowSpan={2}>
                구 분<div className="rc-label">(금전 또는 현물)</div>
              </th>
              <th rowSpan={2}>연월일</th>
              <th colSpan={3}>내 용</th>
              <th rowSpan={2}>금 액</th>
            </tr>
            <tr>
              <th>품명</th>
              <th>수량</th>
              <th>단가</th>
            </tr>
          </thead>
          <tbody>
            {d.lines.map((l) => (
              <tr key={l.name}>
                <td>{RELIGIOUS_DONATION_CODE}</td>
                <td>금전</td>
                <td className="rc-nowrap">{receiptPeriod(d.year)}</td>
                <td className="rc-nowrap">{l.name}</td>
                <td>{formatNumber(l.count)}</td>
                <td />
                <td className="rc-amount">{formatNumber(l.amount)}</td>
              </tr>
            ))}
            {/* 서식처럼 최소 4줄이 보이도록 빈 줄을 채웁니다. */}
            {Array.from({ length: Math.max(0, 4 - d.lines.length) }, (_, i) => (
              <tr key={`blank${i}`}>
                {Array.from({ length: 7 }, (_, j) => (
                  <td key={j} />
                ))}
              </tr>
            ))}
            <tr className="rc-total">
              <td colSpan={4}>합 계</td>
              <td>{formatNumber(d.lines.reduce((s, l) => s + l.count, 0))}</td>
              <td />
              <td className="rc-amount">{formatNumber(d.total)}</td>
            </tr>
          </tbody>
        </table>

        <div className="rc-statement">
          <p>{RECEIPT_REQUEST_TEXT}</p>
          <p className="rc-date">{dateLabel(d.issueDate)}</p>
          <SignLine role="신청인" name={d.donorName} />
        </div>
        <div className="rc-statement rc-issue">
          <p>{RECEIPT_ISSUE_TEXT}</p>
          <p className="rc-date">{dateLabel(d.issueDate)}</p>
          <SignLine role="기부금 수령인" name={c.name} seal={c.sealImage} big />
          <SignLine role="" name={c.pastorName ? `담임목사 ${c.pastorName}` : ''} seal={c.pastorSealImage} />
        </div>
      </div>
    </div>,
    document.body,
  );
}
