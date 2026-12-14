import type { PageKey } from '../../../hooks/useAppShell';
import type { ReportFilters } from '../../../hooks/useReportFilters';
import { useBulkReceipt } from '../../../hooks/useBulkReceipt';
import { formatWon } from '../../../services/domain/amount';
import { bulkReceiptTopFolder } from '../../../services/domain/receipt';
import { Modal } from '../../shared/Modal';
import { Notice } from '../../shared/Notice';
import { Pager } from '../../shared/Pager';
import { ReceiptSheet } from './ReceiptSheet';
import { MissingChurchModal, ReceiptNotices } from './ReceiptCommon';
import { NameWithTag } from './NameWithTag';

interface Props {
  f: ReportFilters;
  onClose(): void;
  onNavigate?(page: PageKey): void;
}

/** 기부금영수증 일괄 발급(연도별, 개인 기준·대표자 합산). 일련번호·주민등록번호·주소는 빈칸으로 인쇄합니다. */
export function BulkReceiptModal({ f, onClose, onNavigate }: Props) {
  const {
    askMissing, blocked, busy, checked, confirmed, demoActive, excludedTypes, isDesktop, issueDate, loading, merged, message, missing, mode, onAction, oneDrive, paging, pickOther, picked, pickedTotal, pickedTypeSums, progress, result, rows, run, selectionKey, setAskMissing, setChecked, setConfirmedFor, setIssueDate, setMode, setOneDrive, setYear, sheets, skipped, stopRef, toggleRow, toggleType, typeSums, year,
  } = useBulkReceipt(f);

  return (
    <>
      <Modal
        open
        onClose={busy ? () => undefined : onClose}
        title={`기부금영수증 일괄 발급 · ${year}년`}
        description="일련번호·주민등록번호·주소는 빈칸으로 인쇄됩니다. 종이에 직접 적어 주세요."
        widthClass="max-w-3xl"
        footer={
          busy ? (
            <button className="btn" onClick={() => (stopRef.current = true)}>
              중지
            </button>
          ) : (
            <>
              <button className="btn" onClick={onClose}>
                닫기
              </button>
              <button className="btn-accent" onClick={() => onAction('print')} disabled={!!blocked}>
                인쇄
              </button>
              <button className="btn-primary" onClick={() => onAction('pdf')} disabled={!!blocked}>
                성도별 PDF 저장
              </button>
            </>
          )
        }
      >
        <div className="space-y-4 text-sm">
          <ReceiptNotices year={year} />
          {progress ? (
            <p className="font-semibold text-blue-700" role="status">
              {progress.done} / {progress.total} 저장 중…
            </p>
          ) : null}
          {result ? (
            <div role="status" className="rounded border border-gray-300 bg-gray-50 p-3">
              <p className="font-semibold">
                {result.saved}건 저장{result.failed.length ? `, ${result.failed.length}건 실패` : ''}
                {result.stopped ? ' (중지함)' : ''}
              </p>
              {result.failed.length ? (
                <ul className="mt-1 list-inside list-disc text-red-700">
                  {result.failed.map((x, i) => (
                    <li key={i}>
                      {x.name}: {x.error}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          <div className="grid grid-cols-3 gap-3">
            <label className="block">
              <span className="label">발급 연도</span>
              <select className="input" value={year} onChange={(e) => setYear(e.target.value)} disabled={busy}>
                {[...new Set([year, ...f.yearOptions])].sort().reverse().map((y) => (
                  <option key={y} value={y}>
                    {y}년
                  </option>
                ))}
              </select>
            </label>
            <div>
              <span className="label">발급 기준</span>
              <div className="flex overflow-hidden rounded border border-gray-300">
                <button type="button" disabled={busy} className={`flex-1 px-3 py-1.5 text-sm ${mode === 'PERSON' ? 'bg-blue-600 text-white' : 'bg-white'}`} aria-pressed={mode === 'PERSON'} onClick={() => setMode('PERSON')}>
                  개인 기준
                </button>
                <button type="button" disabled={busy} className={`flex-1 px-3 py-1.5 text-sm ${mode === 'FAMILY' ? 'bg-blue-600 text-white' : 'bg-white'}`} aria-pressed={mode === 'FAMILY'} onClick={() => setMode('FAMILY')}>
                  대표자 합산
                </button>
              </div>
            </div>
            <label className="block">
              <span className="label">발급일</span>
              <input type="date" className="input" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} disabled={busy} />
            </label>
            {isDesktop ? (
              <p className="col-span-3 text-gray-600">
                저장 위치: 문서\{bulkReceiptTopFolder(year, demoActive)} 폴더에 {mode === 'FAMILY' ? '대표자' : '성도'}별로 저장됩니다.
              </p>
            ) : null}
            {mode === 'FAMILY' ? <p className="col-span-3 text-gray-600">대표자 합산은 현재 묶음 기준으로 묶고 현재 대표자 명의로 발급합니다. 묶음이 없는 성도는 본인 명의입니다.</p> : null}
          </div>

          <fieldset disabled={busy || loading}>
            <legend className="label">포함할 헌금 종류</legend>
            <div className={`flex flex-wrap gap-x-4 gap-y-1 ${loading ? 'opacity-50' : ''}`}>
              {typeSums.map((t) => (
                <label key={t.id} className="flex items-center gap-1.5">
                  <input type="checkbox" checked={!excludedTypes.has(t.id)} onChange={() => toggleType(t.id)} />
                  {t.name} <span className="text-gray-500">{formatWon(pickedTypeSums.get(t.id) ?? 0)}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset disabled={busy || loading} aria-busy={loading}>
            <div className="mb-1 flex items-center gap-3">
              <span className="label mb-0">발급 대상 ({mode === 'FAMILY' ? '대표자 합산' : '개인 기준'})</span>
              <button type="button" className="btn px-2 py-0.5 text-xs" onClick={() => setChecked(new Set(rows.map((r) => r.key)))}>
                전체 선택
              </button>
              <button type="button" className="btn px-2 py-0.5 text-xs" onClick={() => setChecked(new Set())}>
                전체 해제
              </button>
              {loading ? (
                <span className="ml-auto flex items-center gap-1.5 font-semibold text-blue-700" role="status">
                  <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" aria-hidden />
                  {year}년 내역을 불러오는 중…
                </span>
              ) : (
                <span className="ml-auto font-semibold">
                  {picked.length}명 · 합계 <span className="text-blue-700">{formatWon(pickedTotal)}</span>
                </span>
              )}
            </div>
            <div ref={paging.scrollRef} className={`overflow-auto rounded border border-gray-200 transition-opacity ${loading ? 'opacity-50' : ''}`}>
              <table className="w-full text-left">
                <thead className="sticky top-0 bg-gray-50">
                  <tr>
                    <th className="w-10 px-2 py-1" />
                    <th className="w-12 px-2 py-1">번호</th>
                    <th className="px-2 py-1">{mode === 'FAMILY' ? '명의(대표자)' : '성명'}</th>
                    <th className="px-2 py-1 text-right">건수</th>
                    <th className="px-2 py-1 text-right">금액</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(paging.from, paging.to).map((r, i) => (
                    <tr key={r.key} className="border-t border-gray-100 align-top">
                      <td className="px-2 py-1">
                        <input type="checkbox" aria-label={`${r.donorName} 발급`} checked={checked.has(r.key)} onChange={() => toggleRow(r.key)} />
                      </td>
                      <td className="px-2 py-1 text-gray-500">{paging.from + i + 1}</td>
                      <td className="px-2 py-1">
                        <NameWithTag name={r.donorName} tag={r.tag || null} />
                        {r.byMember.length > 1 ? (
                          <details className="text-xs text-amber-800">
                            <summary className="cursor-pointer">합산 {r.byMember.length}명</summary>
                            <ul className="ml-4 list-disc">
                              {r.byMember.map((m) => (
                                <li key={m.memberId ?? m.name}>
                                  {m.name} {formatWon(m.amount)}
                                </li>
                              ))}
                            </ul>
                          </details>
                        ) : null}
                      </td>
                      <td className="px-2 py-1 text-right">{r.count}</td>
                      <td className="px-2 py-1 text-right">{formatWon(r.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager paging={paging} unit="명" />
            {skipped.length ? <p className="mt-1 text-xs text-gray-500">제외: {skipped.map((r) => `${r.donorName || r.byMember.map((m) => m.name).join('·') || '(대표자 없음)'}(${r.skip})`).join(', ')}</p> : null}
          </fieldset>

          {merged.length ? (
            <div className="space-y-2 rounded border border-amber-300 bg-amber-50 p-3">
              <p>
                고른 대상 중 <b>{merged.length}개 묶음</b>은 여러 성도의 헌금이 대표자 명의로 합쳐집니다. 목록의 [합산 N명]을 펼쳐 성도별 금액을 확인하세요.
              </p>
              <p className="text-xs text-amber-800">실제 기부자와 영수증 명의가 다르면 사실과 다른 발급이 될 수 있습니다. 세무서에 확인하세요.</p>
              <label className="flex items-center gap-1.5 font-semibold">
                <input type="checkbox" disabled={busy} checked={confirmed} onChange={(e) => setConfirmedFor(e.target.checked ? selectionKey : '')} />
                합산되는 {merged.length}개 묶음의 성도별 금액과 실제 기부자·공제 대상 여부를 확인했습니다
              </label>
            </div>
          ) : null}
          {/* 안내·오류는 단추 바로 위에(목록을 내려 본 채 단추를 눌러도 보이게) */}
          <Notice message={message} />
          {blocked ? <p className="text-amber-700">{blocked}</p> : null}
          <p className="text-xs text-gray-500">※ 전자기부금영수증을 이미 발급한 성도는 체크하지 마세요(중복 발급). 같은 성도를 개인 기준과 대표자 합산으로 두 번 발급하지 마세요.</p>
        </div>
      </Modal>

      <MissingChurchModal open={askMissing !== null} missing={missing} onClose={() => setAskMissing(null)} onPrint={() => askMissing && run(askMissing)} onNavigate={onNavigate} />

      <Modal
        open={oneDrive !== null}
        onClose={() => setOneDrive(null)}
        title="OneDrive 폴더에는 저장할 수 없습니다"
        footer={
          <>
            <button className="btn" onClick={() => setOneDrive(null)}>
              취소
            </button>
            <button className="btn-primary" onClick={() => void pickOther()}>
              다른 위치 고르기
            </button>
          </>
        }
      >
        <p className="text-sm">
          <b>{oneDrive}</b> 폴더가 OneDrive와 동기화되고 있습니다. 영수증 PDF(성명·금액)가 인터넷(클라우드)에 올라갈 수 있습니다. OneDrive 밖의 다른 폴더로 바꿔 저장하세요.
        </p>
      </Modal>

      {sheets.map((s, i) => (
        <ReceiptSheet key={i} d={s} />
      ))}
    </>
  );
}
