import { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { PageKey } from '../../../hooks/useAppShell';
import type { ReportFilters } from '../../../hooks/useReportFilters';
import { useMonthReader } from '../../../contexts/DonationContext';
import { useMemberById, useMembers } from '../../../contexts/MemberContext';
import { useOfferingTypeById } from '../../../contexts/OfferingTypeContext';
import { useSettings } from '../../../contexts/SettingsContext';
import type { Donation } from '../../../contexts/types';
import { desktop } from '../../../services/desktopBridge';
import { formatWon } from '../../../services/domain/amount';
import { todayString } from '../../../services/domain/dates';
import { bulkReceiptPaths, bulkReceiptTag, bulkReceiptTargets, bulkReceiptTopFolder, dupRegisteredDate, missingChurchFields, receiptByType, receiptLines, receiptTotals, type BulkReceiptMode, type ReceiptLine } from '../../../services/domain/receipt';
import { duplicateNames } from '../../../services/domain/memberName';
import { useDemoActive } from '../../../services/demo/demoState';
import { Modal } from '../../shared/Modal';
import { Notice } from '../../shared/Notice';
import { Pager } from '../../shared/Pager';
import { usePaging } from '../../../hooks/usePaging';
import { createExclusive } from '../../../hooks/exclusive';
import { ReceiptSheet, type ReceiptData } from './ReceiptSheet';
import { flip, MissingChurchModal, ReceiptNotices } from './ReceiptCommon';
import { NameWithTag } from './NameWithTag';

interface Props {
  f: ReportFilters;
  onClose(): void;
  onNavigate?(page: PageKey): void;
}

interface Row {
  key: string;
  donorName: string;
  phoneLast4: string;
  /** 목록 성명 옆 구별 표시(뒷4자리 · 직분 · 동명이인 등록일) */
  tag: string;
  /** 뒷4자리 없는 동명이인의 등록일(성도별 PDF 폴더 구별용) */
  registered: string;
  lines: ReceiptLine[];
  /** 이 명의의 헌금 전부(포함하지 않는 종류도 포함). 헌금 종류 옆 합계를 체크한 사람만으로 낼 때 씀 */
  donations: Donation[];
  total: number;
  count: number;
  /** 대표자 합산에서 이 명의로 합쳐지는 성도별 금액(둘 이상이면 확인 필요) */
  byMember: { memberId: string | null; name: string; amount: number }[];
  /** 제외 사유(합계 0원·대표자 없음). 없으면 발급 대상 */
  skip: string;
}

type Result = { saved: number; failed: { name: string; error: string }[]; stopped: boolean };

const PAGE_SIZE = 10;
const MONTHS = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'];
// 화면이 영수증 한 장을 다 그린 뒤 PDF로 찍도록 두 프레임과 도장 이미지 디코딩을 기다립니다.
const painted = async () => {
  await new Promise<void>((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok())));
  await Promise.all([...document.querySelectorAll<HTMLImageElement>('.receipt-print img')].map((img) => (img.decode ? img.decode() : Promise.resolve()).catch(() => undefined)));
};

/** 기부금영수증 일괄 발급(연도별, 개인 기준·대표자 합산). 일련번호·주민등록번호·주소는 빈칸으로 인쇄합니다. */
export function BulkReceiptModal({ f, onClose, onNavigate }: Props) {
  const members = useMembers();
  const memberById = useMemberById();
  const typeById = useOfferingTypeById();
  const { churchInfo: church } = useSettings();
  const demoActive = useDemoActive();
  const isDesktop = !!desktop();
  const readMonth = useMonthReader();
  // 읽어 온 연도와 내역. 연도를 바꾸는 동안에는 앞 연도 목록을 흐리게 둔 채 읽어(창 크기가 줄었다 늘지 않게) loading으로 막습니다.
  const [loaded, setLoaded] = useState<{ year: string; list: Donation[] } | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  // 발급 연도: 보고서 화면에서 고른 연도로 시작하고 창 안에서 바꿀 수 있습니다(주별 화면에서 열거나, 1월에 지난해 영수증을 낼 때).
  const [year, setYearState] = useState(f.year);
  const [issueDate, setIssueDate] = useState(todayString);
  const [mode, setModeState] = useState<BulkReceiptMode>('PERSON');
  const [confirmedFor, setConfirmedFor] = useState(''); // 확인란을 체크했을 때의 선택 상태(바뀌면 확인이 풀림)
  const [excludedTypes, setExcludedTypes] = useState<ReadonlySet<string>>(new Set());
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set()); // 처음에는 아무도 고르지 않음(실수로 전원 발급하지 않게)
  const [askMissing, setAskMissing] = useState<null | 'print' | 'pdf'>(null);
  const [oneDrive, setOneDrive] = useState<string | null>(null); // OneDrive 경고에 보여 줄 폴더 경로
  const [sheets, setSheets] = useState<ReceiptData[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [message, setMessage] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const stopRef = useRef(false);
  // 저장 위치를 확인하는 동안 단추가 아직 살아 있어, 두 번 누르면 저장이 둘 돌며 한 화면(영수증 한 장)을 함께 써 다른 성도의 영수증이 찍힐 수 있습니다.
  const pdfBusy = useRef(false);
  const exclusive = useMemo(() => createExclusive(pdfBusy), []);
  const busy = progress !== null;
  const loading = !loadFailed && loaded?.year !== year;
  const donations = loaded?.list ?? null;

  useEffect(() => {
    let stop = false;
    setLoadFailed(false);
    // 보고서가 이미 올려 둔 달은 다시 읽지 않고(메모리에 두 벌 생기지 않음) 나머지 달은 동시에 읽습니다.
    void Promise.all(MONTHS.map((mm) => readMonth(`${year}-${mm}`)))
      .then((parts) => parts.flat())
      .then((list) => !stop && setLoaded({ year, list }))
      .catch(() => !stop && setLoadFailed(true));
    return () => {
      stop = true;
    };
  }, [year, readMonth]);

  const named = useMemo(() => (donations ?? []).filter((d) => d.memberId !== null), [donations]);
  const typeSums = useMemo(() => receiptByType(named, typeById), [named, typeById]);
  const dup = useMemo(() => duplicateNames(members), [members]);
  const { all: everyone, rows, skipped } = useMemo(() => {
    const all = bulkReceiptTargets(named, members, memberById, typeById, mode).map((t): Row => {
      const { total, byMember } = receiptTotals(t.donations, excludedTypes);
      const holder = t.holderId ? memberById.get(t.holderId) : undefined;
      return {
        key: t.key,
        donorName: t.donorName,
        phoneLast4: t.phoneLast4,
        tag: bulkReceiptTag(holder, dup),
        registered: dupRegisteredDate(holder, dup),
        lines: receiptLines(t.byType, excludedTypes),
        donations: t.donations,
        total,
        count: t.donations.filter((d) => !excludedTypes.has(d.offeringTypeId)).length,
        byMember,
        skip: !t.donorName ? '대표자 없음' : total <= 0 ? '합계 0원' : '',
      };
    });
    return { all, rows: all.filter((r) => !r.skip), skipped: all.filter((r) => r.skip) };
  }, [named, members, memberById, typeById, excludedTypes, mode, dup]);
  // 기준·포함 종류를 바꾸면 대상이 달라지므로 1쪽으로 돌아갑니다.
  const paging = usePaging(rows.length, PAGE_SIZE, `${year}|${mode}|${[...excludedTypes].sort().join(',')}`);
  const picked = useMemo(() => rows.filter((r) => checked.has(r.key)), [rows, checked]);
  const pickedTotal = picked.reduce((s, r) => s + r.total, 0);
  // 헌금 종류 목록은 연도 전체에서(아무도 고르지 않아도 켜고 끌 수 있게), 옆 금액은 체크한 사람들만의 합계
  const pickedTypeSums = useMemo(() => new Map(receiptByType(picked.flatMap((r) => r.donations), typeById).map((t) => [t.id, t.amount])), [picked, typeById]);
  const merged = picked.filter((r) => r.byMember.length > 1);
  // 확인은 지금 고른 대상·종류에만 유효합니다. 기준·종류·체크가 바뀌면 다시 확인해야 합니다.
  const selectionKey = `${mode}|${[...excludedTypes].sort().join(',')}|${[...checked].sort().join(',')}`;
  const confirmed = confirmedFor === selectionKey;
  const missing = missingChurchFields(church);
  const blocked = loadFailed
    ? '헌금 내역을 읽지 못했습니다. 창을 닫고 다시 열어 주세요.'
    : loading
      ? '헌금 내역을 불러오는 중입니다.'
      : rows.length === 0
        ? '발급할 성도가 없습니다.'
        : picked.length === 0
          ? '발급할 성도를 체크하세요.'
        : merged.length && !confirmed
          ? '합산되는 묶음의 성도별 금액을 확인하고 아래 확인란을 체크하세요.'
          : null;

  const setMode = (m: BulkReceiptMode) => {
    setModeState(m);
    setChecked(new Set()); // 개인과 묶음은 목록 키가 달라 체크를 처음 상태(모두 해제)로 돌립니다.
  };
  const setYear = (y: string) => {
    setYearState(y);
    setChecked(new Set()); // 다른 해의 대상은 금액이 달라 체크를 처음 상태(모두 해제)로 돌립니다.
  };
  const toggleType = (id: string) => setExcludedTypes((cur) => flip(cur, id));
  const toggleRow = (key: string) => setChecked((cur) => flip(cur, key));
  const sheetOf = (r: Row): ReceiptData => ({ serial: '', donorName: r.donorName, rrn: '', address: '', year, lines: r.lines, total: r.total, issueDate, church: church ?? {}, demo: demoActive });

  const printAll = async () => {
    if (sheets.length) return; // 영수증이 그려져 있으면 인쇄가 진행 중: 두 번 눌러도 인쇄 창은 한 번만
    flushSync(() => setSheets(picked.map(sheetOf)));
    await painted(); // 도장 그림까지 그려진 뒤 인쇄합니다(PDF 저장과 같은 기다림).
    // window.print()가 인쇄 창이 닫힐 때까지 멈춘다고 기대하지 않고, 인쇄가 끝났다는 알림을 받고 지웁니다.
    window.addEventListener('afterprint', () => setSheets([]), { once: true });
    window.print();
  };

  const saveAll = async (base: string) => {
    const d = desktop();
    if (!d) return;
    const top = bulkReceiptTopFolder(year, demoActive);
    // 동명이인 폴더는 등록일로 나누고, 그래도 겹칠 때의 _2는 체크·제외 여부와 상관없이 걸러 내기 전 목록 순서로 정합니다(나눠 발급해도 섞이지 않게).
    const all = bulkReceiptPaths(everyone, year, demoActive);
    const paths = picked.map((r) => all[everyone.indexOf(r)]);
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

  const startPdf = () => exclusive(async () => {
    const d = desktop();
    // 브라우저는 파일을 폴더에 바로 쓸 수 없습니다. 단추는 같은 자리에 두고(헷갈리지 않게) 할 수 있는 방법을 알려 줍니다.
    if (!d) return setMessage({ kind: 'info', text: "성도별 PDF 저장은 PC 앱에서만 됩니다. 브라우저에서는 [인쇄]를 누른 뒤 인쇄 창의 대상(프린터)에서 'PDF로 저장'을 고르면 고른 성도 전원이 PDF 파일 하나로 저장됩니다." });
    const info = await d.receiptBaseInfo().catch((err: Error) => ({ error: err.message }));
    if ('error' in info) return setMessage({ kind: 'error', text: info.error });
    if (info.onOneDrive) return setOneDrive(info.label);
    await saveAll('documents');
  });

  const pickOther = () => exclusive(async () => {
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
  });

  const run = (what: 'print' | 'pdf') => {
    setAskMissing(null);
    if (what === 'print') void printAll();
    else void startPdf();
  };
  // 브라우저의 성도별 PDF 저장은 안내만 하므로 교회 정보 확인창을 거치지 않습니다.
  const onAction = (what: 'print' | 'pdf') => (missing.length && (what === 'print' || isDesktop) ? setAskMissing(what) : run(what));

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
