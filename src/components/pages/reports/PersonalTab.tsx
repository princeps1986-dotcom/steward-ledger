import { useDonationEditor } from '../../../hooks/useDonationEditor';
import { useNameTag } from '../../../hooks/useNameTag';
import { usePaging } from '../../../hooks/usePaging';
import { usePersonalReport } from '../../../hooks/usePersonalReport';
import { type ReportFilters } from '../../../hooks/useReportFilters';
import { formatWon } from '../../../services/domain/amount';
import { MemberPicker } from '../../shared/MemberPicker';
import { DateText } from '../../shared/DateText';
import { Pager } from '../../shared/Pager';
import { DonationEditModal } from './DonationEditModal';
import { ReceiptModal } from './ReceiptModal';
import { BulkReceiptModal } from './BulkReceiptModal';
import { allowed } from '../../../services/auth/access';
import { useState } from 'react';
import type { PageKey } from '../../../hooks/useAppShell';
import { NameWithTag } from './NameWithTag';

const PAGE_SIZE = 100;
const ROW_HEIGHT = 40;
// 칸 너비를 고정합니다(1fr은 머리글·내역 줄마다 따로 정해져 칸이 어긋남). 옆으로 스크롤하면 전체가 함께 움직입니다.
const GRID = 'grid grid-cols-[135px_150px_140px_130px_224px_120px] items-center';

export function PersonalTab({ f, onNavigate }: { f: ReportFilters; onNavigate?(page: PageKey): void }) {
  const r = usePersonalReport(f);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const canIssue = allowed('receipt:issue');
  const tagOf = useNameTag(true);
  const editor = useDonationEditor();
  const paging = usePaging(r.rows.length, PAGE_SIZE, `${r.selectedId}|${r.mode}|${f.label}`);

  return (
    <section className="card space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-80">
          <span className="label">성도 검색 (비활성 성도 포함)</span>
          <MemberPicker options={r.options} value={r.selectedId ?? ''} onChange={r.select} ariaLabel="성도 검색" placeholder="이름·연락처 뒷자리 (↑↓ 이동 · Enter 선택)" clearLabel="선택 해제" />
        </div>
        {f.periodType === 'YEAR' ? (
        <div className="flex overflow-hidden rounded border border-gray-300">
          <button className={`px-3 py-1.5 text-sm ${r.mode === 'PERSON' ? 'bg-blue-600 text-white' : 'bg-white'}`} aria-pressed={r.mode === 'PERSON'} onClick={() => r.setMode('PERSON')}>
            개인 기준 조회
          </button>
          <button className={`px-3 py-1.5 text-sm ${r.mode === 'FAMILY' ? 'bg-blue-600 text-white' : 'bg-white'}`} aria-pressed={r.mode === 'FAMILY'} onClick={() => r.setMode('FAMILY')}>
            대표자 합산 조회
          </button>
        </div>
        ) : null}
        {r.mode === 'FAMILY' ? (
          <div>
            <span className="label">합산 기준</span>
            <div className="flex overflow-hidden rounded border border-gray-300">
              <button className={`px-3 py-1.5 text-sm ${f.basis === 'CURRENT' ? 'bg-blue-600 text-white' : 'bg-white'}`} aria-pressed={f.basis === 'CURRENT'} onClick={() => f.setBasis('CURRENT')}>
                현재 묶음 기준
              </button>
              <button className={`px-3 py-1.5 text-sm ${f.basis === 'SNAPSHOT' ? 'bg-blue-600 text-white' : 'bg-white'}`} aria-pressed={f.basis === 'SNAPSHOT'} onClick={() => f.setBasis('SNAPSHOT')}>
                헌금 당시 묶음 기준
              </button>
            </div>
          </div>
        ) : null}
        {/* 기간이 주별·월별이어도 보이게 하고, 누르면 연도별로 바꿔 엽니다(영수증은 연도 단위). */}
        {canIssue ? (
          <button
            className="btn ml-auto"
            onClick={() => {
              if (f.periodType !== 'YEAR') f.setPeriodType('YEAR');
              setBulkOpen(true);
            }}
          >
            기부금영수증 일괄 발급
          </button>
        ) : null}
      </div>
      {bulkOpen ? <BulkReceiptModal f={f} onClose={() => setBulkOpen(false)} onNavigate={onNavigate} /> : null}
      {f.periodType !== 'YEAR' ? <p className="-mt-2 text-xs text-gray-500">※ 대표자 합산 조회는 연도별 보고서에서만 가능합니다.</p> : null}

      {r.hasSelection ? (
        <>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <b>{r.selectedLabel}</b> · {r.mode === 'PERSON' ? '개인' : '대표자 합산'} · {f.label}
            {r.mode === 'FAMILY' ? (
              // 테마 색 변수가 정의된 blue-100/400/600/700만 써서 네 테마(어두운 테마 포함) 모두에서 글씨가 읽히게 합니다.
              <span className="rounded border border-l-4 border-blue-400 border-l-blue-600 bg-blue-100 px-3 py-1 text-base font-bold text-blue-700">
                <span className="mr-1.5 text-xs font-semibold">대표자</span>
                {r.headLabel}
              </span>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2">
            {r.byType.map((t) => (
              <span key={t.id} className="rounded bg-gray-100 px-3 py-1 text-sm">
                {t.name} <b>{formatWon(t.amount)}</b> ({t.count}건)
              </span>
            ))}
            <span className="rounded bg-blue-600 px-3 py-1 text-sm text-white">
              합계 <b>{formatWon(r.total)}</b> ({r.rows.length}건)
            </span>
            {f.periodType === 'YEAR' && canIssue ? (
              <button className="btn-primary ml-auto px-3 py-1 text-sm" onClick={() => setReceiptOpen(true)}>
                기부금영수증
              </button>
            ) : null}
          </div>
          {receiptOpen ? <ReceiptModal r={r} f={f} onClose={() => setReceiptOpen(false)} onNavigate={onNavigate} /> : null}

          {/* 머리글과 내역을 한 스크롤 영역에 둬서, 옆으로 밀면 머리글 칸도 같이 움직입니다(머리글은 위쪽에 고정). */}
          <div ref={paging.scrollRef} aria-busy={r.loading} className={`max-h-[480px] overflow-auto rounded border transition-opacity ${r.stale ? 'opacity-60' : ''}`}>
            <div className={`${GRID} sticky top-0 z-10 w-max min-w-full border-b bg-gray-50 px-2 py-1.5 text-xs font-semibold text-gray-600`}>
              <span>날짜</span>
              <span className="sticky left-2 z-20 bg-gray-50">표기명</span>
              <span>헌금 종류</span>
              <span className="text-right">금액</span>
              <span className="pl-3">메모</span>
              <span className="text-right">관리</span>
            </div>
            <div>
              {r.rows.slice(paging.from, paging.to).map(({ donation, typeName, amountLabel }) => (
                <div key={donation.id} className={`${GRID} w-max min-w-full border-b border-gray-100 px-2 text-sm`} style={{ height: ROW_HEIGHT }}>
                  <DateText date={donation.date} />
                  <span className="sticky left-2 z-0 truncate bg-white">
                    <NameWithTag name={donation.donorDisplayName} tag={tagOf(donation.memberId)} />
                  </span>
                  <span>{typeName}</span>
                  <span className="text-right tabular-nums">{amountLabel}</span>
                  <span className="truncate pl-3 text-gray-600">{donation.memo}</span>
                  <span className="flex justify-end gap-1">
                    <button className="btn px-2 py-0.5 text-xs" onClick={() => editor.open(donation, 'EDIT')}>
                      수정
                    </button>
                    <button className="btn px-2 py-0.5 text-xs" onClick={() => editor.open(donation, 'DELETE')}>
                      삭제
                    </button>
                  </span>
                </div>
              ))}
            </div>
            {/* 이전 결과가 있으면 흐리게 두고, 결과가 없을 때만 빈 줄을 보여 줍니다(300ms 넘게 걸릴 때만). */}
            {r.loading && r.rows.length === 0 ? (
              r.slow ? (
                <>
                  {[0, 1, 2].map((i) => (
                    <div key={i} aria-hidden="true" className={`${GRID} w-max min-w-full border-b border-gray-100 px-2`} style={{ height: ROW_HEIGHT }}>
                      {[0, 1, 2, 3, 4, 5].map((c) => (
                        <span key={c} className="mr-3 h-3 rounded bg-gray-100" />
                      ))}
                    </div>
                  ))}
                  <p role="status" className="px-3 py-4 text-center text-sm text-gray-500">
                    내역을 불러오고 있습니다…
                  </p>
                </>
              ) : null
            ) : r.failed ? (
              <p role="alert" className="px-3 py-4 text-center text-sm text-red-600">
                내역을 불러오지 못했습니다. 다시 선택해 주세요.
              </p>
            ) : r.rows.length === 0 ? (
              <p className="px-3 py-4 text-center text-sm text-gray-500">해당 기간 내역이 없습니다.</p>
            ) : null}
          </div>
          <Pager paging={paging} />
        </>
      ) : (
        <div className="rounded border border-dashed border-gray-300 bg-gray-50 px-4 py-10 text-center">
          <p className="text-base font-semibold text-gray-700">조회할 성도를 선택하세요</p>
          <p className="mt-1 text-sm text-gray-500">위 검색창에 이름이나 연락처 뒷자리를 입력하면 내역을 볼 수 있습니다.</p>
        </div>
      )}
      <DonationEditModal editor={editor} />
    </section>
  );
}
