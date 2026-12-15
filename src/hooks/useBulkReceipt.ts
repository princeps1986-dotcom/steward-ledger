import { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { ReportFilters } from './useReportFilters';
import { useMonthReader } from '../contexts/DonationContext';
import { useMemberById, useMembers } from '../contexts/MemberContext';
import { useOfferingTypeById } from '../contexts/OfferingTypeContext';
import { useSettings } from '../contexts/SettingsContext';
import type { Donation } from '../contexts/types';
import { desktop } from '../services/desktopBridge';
import { todayString } from '../services/domain/dates';
import { bulkReceiptPaths, bulkReceiptTag, bulkReceiptTargets, bulkReceiptTopFolder, dupRegisteredDate, missingChurchFields, receiptByType, receiptLines, receiptTotals, type BulkReceiptMode, type ReceiptLine } from '../services/domain/receipt';
import { duplicateNames } from '../services/domain/memberName';
import { useDemoActive } from '../services/demo/demoState';
import { usePaging } from './usePaging';
import { createExclusive } from './exclusive';
import type { ReceiptData } from '../components/pages/reports/ReceiptSheet';
import { flip } from '../components/pages/reports/ReceiptCommon';

export interface BulkReceiptRow {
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

export type BulkReceiptResult = { saved: number; failed: { name: string; error: string }[]; stopped: boolean };

const PAGE_SIZE = 10;
const MONTHS = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'];
// 화면이 영수증 한 장을 다 그린 뒤 PDF로 찍도록 두 프레임과 도장 이미지 디코딩을 기다립니다.
const painted = async () => {
  await new Promise<void>((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok())));
  await Promise.all([...document.querySelectorAll<HTMLImageElement>('.receipt-print img')].map((img) => (img.decode ? img.decode() : Promise.resolve()).catch(() => undefined)));
};


/** 기부금영수증 일괄 발급 창의 동작(연도 내역 읽기, 대상·체크·확인, 인쇄·성도별 PDF 저장). 화면은 BulkReceiptModal. */
export function useBulkReceipt(f: ReportFilters) {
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
  const [result, setResult] = useState<BulkReceiptResult | null>(null);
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
    const all = bulkReceiptTargets(named, members, memberById, typeById, mode).map((t): BulkReceiptRow => {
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
  // 확인은 지금 고른 대상·종류에만 유효합니다. 연도·기준·종류·체크가 바뀌면 다시 확인해야 합니다.
  const selectionKey = `${year}|${mode}|${[...excludedTypes].sort().join(',')}|${[...checked].sort().join(',')}`;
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
  const sheetOf = (r: BulkReceiptRow): ReceiptData => ({ serial: '', donorName: r.donorName, rrn: '', address: '', year, lines: r.lines, total: r.total, issueDate, church: church ?? {}, demo: demoActive });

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
    const res: BulkReceiptResult = { saved: 0, failed: [], stopped: false };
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

  return { askMissing, blocked, busy, checked, confirmed, demoActive, excludedTypes, isDesktop, issueDate, loading, merged, message, missing, mode, onAction, oneDrive, paging, pickOther, picked, pickedTotal, pickedTypeSums, progress, result, rows, run, selectionKey, setAskMissing, setChecked, setConfirmedFor, setIssueDate, setMode, setOneDrive, setYear, sheets, skipped, stopRef, toggleRow, toggleType, typeSums, year };
}
