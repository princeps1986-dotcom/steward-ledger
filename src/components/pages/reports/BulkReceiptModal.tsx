import { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { PageKey } from '../../../hooks/useAppShell';
import type { ReportFilters } from '../../../hooks/useReportFilters';
import { useMemberById, useMembers } from '../../../contexts/MemberContext';
import { useOfferingTypeById } from '../../../contexts/OfferingTypeContext';
import { useSettings } from '../../../contexts/SettingsContext';
import type { Donation } from '../../../contexts/types';
import { desktop } from '../../../services/desktopBridge';
import { formatWon } from '../../../services/domain/amount';
import { todayString } from '../../../services/domain/dates';
import { bulkReceiptPaths, bulkReceiptTargets, bulkReceiptTopFolder, missingChurchFields, receiptByType, receiptLines, receiptTotals, type ReceiptLine } from '../../../services/domain/receipt';
import { useDemoActive } from '../../../services/demo/demoState';
import { readMonth } from '../../../services/storage/storageService';
import { Modal } from '../../shared/Modal';
import { Notice } from '../../shared/Notice';
import { Pager } from '../../shared/Pager';
import { usePaging } from '../../../hooks/usePaging';
import { ReceiptSheet, type ReceiptData } from './ReceiptSheet';

interface Props {
  f: ReportFilters;
  onClose(): void;
  onNavigate?(page: PageKey): void;
}

interface Row {
  key: string;
  donorName: string;
  phoneLast4: string;
  lines: ReceiptLine[];
  total: number;
  count: number;
}

type Result = { saved: number; failed: { name: string; error: string }[]; stopped: boolean };

const PAGE_SIZE = 10;
const MONTHS = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'];
// 화면이 영수증 한 장을 다 그린 뒤 PDF로 찍도록 두 프레임과 도장 이미지 디코딩을 기다립니다.
const painted = async () => {
  await new Promise<void>((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok())));
  await Promise.all([...document.querySelectorAll<HTMLImageElement>('.receipt-print img')].map((img) => (img.decode ? img.decode() : Promise.resolve()).catch(() => undefined)));
};

/** 기부금영수증 일괄 발급(연도별, 개인 기준). 일련번호·주민등록번호·주소는 빈칸으로 인쇄합니다. */
export function BulkReceiptModal({ f, onClose, onNavigate }: Props) {
  const members = useMembers();
  const memberById = useMemberById();
  const typeById = useOfferingTypeById();
  const { churchInfo: church, lockedYears } = useSettings();
  const demoActive = useDemoActive();
  const isDesktop = !!desktop();
  const [donations, setDonations] = useState<Donation[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [issueDate, setIssueDate] = useState(todayString);
  const [excludedTypes, setExcludedTypes] = useState<ReadonlySet<string>>(new Set());
  const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(new Set());
  const [askMissing, setAskMissing] = useState<null | 'print' | 'pdf'>(null);
  const [oneDrive, setOneDrive] = useState<string | null>(null); // OneDrive 경고에 보여 줄 폴더 경로
  const [sheets, setSheets] = useState<ReceiptData[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [message, setMessage] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const stopRef = useRef(false);
  const busy = progress !== null;

  useEffect(() => {
    let stop = false;
    void (async () => {
      const out: Donation[] = [];
      for (const mm of MONTHS) out.push(...(await readMonth(`${f.year}-${mm}`)));
      return out;
    })()
      .then((list) => !stop && setDonations(list))
      .catch(() => !stop && setLoadFailed(true));
    return () => {
      stop = true;
    };
  }, [f.year]);

  const named = useMemo(() => (donations ?? []).filter((d) => d.memberId !== null), [donations]);
  const typeSums = useMemo(() => receiptByType(named, typeById), [named, typeById]);
  const { rows, skipped } = useMemo(() => {
    const all = bulkReceiptTargets(named, members, memberById, typeById, 'PERSON').map(
      (t): Row => ({ key: t.key, donorName: t.donorName, phoneLast4: t.phoneLast4, lines: receiptLines(t.byType, excludedTypes), total: receiptTotals(t.donations, excludedTypes).total, count: t.donations.filter((d) => !excludedTypes.has(d.offeringTypeId)).length }),
    );
    return { rows: all.filter((r) => r.total > 0 && r.donorName), skipped: all.filter((r) => !(r.total > 0 && r.donorName)) };
  }, [named, members, memberById, typeById, excludedTypes]);
  // 포함 종류를 바꾸면 대상이 달라지므로 1쪽으로 돌아갑니다.
  const paging = usePaging(rows.length, PAGE_SIZE, [...excludedTypes].sort().join(','));
  const picked = rows.filter((r) => !unchecked.has(r.key));
  const pickedTotal = picked.reduce((s, r) => s + r.total, 0);
  const missing = missingChurchFields(church);
  const blocked = loadFailed ? '헌금 내역을 읽지 못했습니다. 창을 닫고 다시 열어 주세요.' : !donations ? '헌금 내역을 불러오는 중입니다.' : picked.length === 0 ? '발급할 성도가 없습니다.' : null;

  const toggleType = (id: string) => setExcludedTypes((cur) => flip(cur, id));
  const toggleRow = (key: string) => setUnchecked((cur) => flip(cur, key));
  const sheetOf = (r: Row): ReceiptData => ({ serial: '', donorName: r.donorName, rrn: '', address: '', year: f.year, lines: r.lines, total: r.total, issueDate, church: church ?? {}, demo: demoActive });

  const printAll = () => {
    flushSync(() => setSheets(picked.map(sheetOf)));
    window.print(); // 인쇄 창이 닫힐 때까지 기다립니다.
    setSheets([]);
  };

  const saveAll = async (base: string) => {
    const d = desktop();
    if (!d) return;
    const top = bulkReceiptTopFolder(f.year, demoActive);
    const paths = bulkReceiptPaths(picked, f.year, demoActive);
    const list = picked;
    stopRef.current = false;
    setResult(null);
    setMessage(null);
    const res: Result = { saved: 0, failed: [], stopped: false };
    let first = '';
    setProgress({ done: 0, total: list.length });
    for (let i = 0; i < list.length; i++) {
      if (stopRef.current) {
        res.stopped = true;
        break;
      }
      setSheets([sheetOf(list[i])]);
      await painted();
      const out = await d.receiptSavePdfTo(base, top, paths[i].folder, paths[i].file).catch((err: Error) => ({ error: err.message }));
      if ('path' in out) {
        res.saved++;
        first ||= out.path;
      } else res.failed.push({ name: list[i].phoneLast4 ? `${list[i].donorName}(${list[i].phoneLast4})` : list[i].donorName, error: out.error });
      setProgress({ done: i + 1, total: list.length });
      // 첫 파일부터 실패하면(권한·저장 위치 문제) 나머지도 똑같이 실패하므로 멈춥니다.
      if (i === 0 && !res.saved) break;
    }
    setSheets([]);
    setProgress(null);
    setResult(res);
    if (first) void d.showInFolder(first);
  };

  const startPdf = async () => {
    const d = desktop();
    if (!d) return;
    const info = await d.receiptBaseInfo().catch((err: Error) => ({ error: err.message }));
    if ('error' in info) return setMessage({ kind: 'error', text: info.error });
    if (info.onOneDrive) return setOneDrive(info.label);
    await saveAll('documents');
  };

  const pickOther = async () => {
    const d = desktop();
    if (!d) return;
    const pick = await d.receiptPickBase().catch((err: Error) => ({ error: err.message }));
    if (!pick) return; // 고르기 창에서 취소: 경고창 그대로
    if ('error' in pick) {
      setOneDrive(null);
      return setMessage({ kind: 'error', text: pick.error });
    }
    if (pick.onOneDrive) return setOneDrive(pick.label); // 고른 곳도 OneDrive: 다시 경고
    setOneDrive(null);
    await saveAll(pick.token);
  };

  const run = (what: 'print' | 'pdf') => {
    setAskMissing(null);
    if (what === 'print') printAll();
    else void startPdf();
  };
  const onAction = (what: 'print' | 'pdf') => (missing.length ? setAskMissing(what) : run(what));

  return (
    <>
      <Modal
        open
        onClose={busy ? () => undefined : onClose}
        title={`기부금영수증 일괄 발급 · ${f.year}년`}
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
              <button className="btn" onClick={() => onAction('print')} disabled={!!blocked}>
                인쇄·PDF
              </button>
              {isDesktop ? (
                <button className="btn-primary" onClick={() => onAction('pdf')} disabled={!!blocked}>
                  성도별 PDF 저장
                </button>
              ) : null}
            </>
          )
        }
      >
        <div className="space-y-4 text-sm">
          <Notice message={message} />
          {demoActive ? <Notice message={{ kind: 'error', text: '시연 데이터가 있어 시험용으로만 인쇄됩니다. 영수증 전체에 "시연용 · 효력 없음"이 크게 찍힙니다.' }} /> : null}
          {!lockedYears.includes(f.year) ? <Notice message={{ kind: 'error', text: `${f.year}년은 아직 마감하지 않은 연도입니다. 발급 뒤 헌금을 고치면 영수증과 장부가 달라집니다.` }} /> : null}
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

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="label">발급일</span>
              <input type="date" className="input" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} disabled={busy} />
            </label>
            {isDesktop ? (
              <div>
                <span className="label">저장 위치</span>
                <p className="py-2 text-gray-600">
                  문서\{bulkReceiptTopFolder(f.year, demoActive)} 폴더에 성도별로 저장됩니다.
                </p>
              </div>
            ) : null}
          </div>

          <fieldset disabled={busy}>
            <legend className="label">포함할 헌금 종류</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {typeSums.map((t) => (
                <label key={t.id} className="flex items-center gap-1.5">
                  <input type="checkbox" checked={!excludedTypes.has(t.id)} onChange={() => toggleType(t.id)} />
                  {t.name} <span className="text-gray-500">{formatWon(t.amount)}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset disabled={busy}>
            <div className="mb-1 flex items-center gap-3">
              <span className="label mb-0">발급 대상 (개인 기준)</span>
              <button type="button" className="btn px-2 py-0.5 text-xs" onClick={() => setUnchecked(new Set())}>
                전체 선택
              </button>
              <button type="button" className="btn px-2 py-0.5 text-xs" onClick={() => setUnchecked(new Set(rows.map((r) => r.key)))}>
                전체 해제
              </button>
              <span className="ml-auto font-semibold">
                {picked.length}명 · 합계 <span className="text-blue-700">{formatWon(pickedTotal)}</span>
              </span>
            </div>
            <div ref={paging.scrollRef} className="overflow-auto rounded border border-gray-200">
              <table className="w-full text-left">
                <thead className="sticky top-0 bg-gray-50">
                  <tr>
                    <th className="w-10 px-2 py-1" />
                    <th className="w-12 px-2 py-1">번호</th>
                    <th className="px-2 py-1">성명</th>
                    <th className="px-2 py-1 text-right">건수</th>
                    <th className="px-2 py-1 text-right">금액</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(paging.from, paging.to).map((r, i) => (
                    <tr key={r.key} className="border-t border-gray-100">
                      <td className="px-2 py-1">
                        <input type="checkbox" aria-label={`${r.donorName} 발급`} checked={!unchecked.has(r.key)} onChange={() => toggleRow(r.key)} />
                      </td>
                      <td className="px-2 py-1 text-gray-500">{paging.from + i + 1}</td>
                      <td className="px-2 py-1">
                        {r.donorName}
                        {r.phoneLast4 ? <span className="ml-1 text-xs text-gray-500">({r.phoneLast4})</span> : null}
                      </td>
                      <td className="px-2 py-1 text-right">{r.count}</td>
                      <td className="px-2 py-1 text-right">{formatWon(r.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager paging={paging} unit="명" />
            {skipped.length ? <p className="mt-1 text-xs text-gray-500">제외(합계 0원): {skipped.map((r) => r.donorName).join(', ')}</p> : null}
          </fieldset>
          {blocked ? <p className="text-amber-700">{blocked}</p> : null}
          <p className="text-xs text-gray-500">※ 전자기부금영수증을 이미 발급한 성도는 목록에서 체크를 풀어 중복 발급하지 마세요.</p>
        </div>
      </Modal>

      <Modal
        open={askMissing !== null}
        onClose={() => setAskMissing(null)}
        title="교회 정보가 비어 있습니다"
        footer={
          <>
            {onNavigate ? (
              <button className="btn" onClick={() => onNavigate('offerings')}>
                헌금 종류로 이동
              </button>
            ) : null}
            <button className="btn-primary" onClick={() => askMissing && run(askMissing)}>
              빈칸으로 인쇄(종이에 직접 적기)
            </button>
          </>
        }
      >
        <p className="text-sm">
          교회 정보 중 <b>{missing.join(', ')}</b>이(가) 비어 있습니다. 헌금 종류 화면에서 먼저 입력하세요.
        </p>
      </Modal>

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

function flip(cur: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(cur);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}
