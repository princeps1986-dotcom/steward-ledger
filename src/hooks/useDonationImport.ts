import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { useDonationActions } from '../contexts/DonationContext';
import { useMembers } from '../contexts/MemberContext';
import { useOfferingTypes } from '../contexts/OfferingTypeContext';
import { useSettings } from '../contexts/SettingsContext';
import type { Donation, DonationDraft } from '../contexts/types';
import { formatWon } from '../services/domain/amount';
import { readImportFile } from '../services/import/memberImportService';
import {
  donationTemplateCsv,
  batchLabel,
  fileDateError,
  matchDonationRows,
  normalizeDonationRows,
  parsePastedDonations,
  type DonationImportRow,
  type MatchedDonationRow,
} from '../services/import/donationImportService';
import { downloadText } from '../services/downloadBridge';
import { readDay } from '../services/storage/storageService';
import { createExclusive } from './exclusive';

const STATUS_LABEL = { OK: '저장', WARN: '확인', ERROR: '오류', SAVED: '이미 저장' } as const;

const READ_FAILED = '이미 저장된 헌금을 읽지 못해 미리보기를 만들지 못했습니다. 자료를 다시 불러오세요. 계속 같으면 앱을 닫았다가 다시 실행하세요.';

export function useDonationImport(onDone: () => void) {
  const members = useMembers();
  const allTypes = useOfferingTypes();
  const settings = useSettings();
  const actions = useDonationActions();

  const [fileName, setFileName] = useState('');
  // 새로 불러올 때마다 늘어, 미리보기를 1쪽으로 돌립니다(붙여넣기는 이름이 늘 같음).
  const [loadId, setLoadId] = useState(0);
  const [rows, setRows] = useState<DonationImportRow[] | null>(null);
  const [hasDateColumn, setHasDateColumn] = useState(true);
  const [defaultDate, setDefaultDate] = useState('');
  const [matched, setMatched] = useState<MatchedDonationRow[]>([]);
  const [largeConfirmed, setLargeConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const requestRef = useRef(0);
  /** 불러온 줄 수. 저장할 때 남은 줄과의 차이가 화면에서 제거한 건수입니다. */
  const loadedRef = useRef(0);
  const busyRef = useRef(false);
  /** 마지막으로 시작한 불러오기 번호. 늦게 끝난 이전 읽기 결과를 버립니다. */
  const loadRequestRef = useRef(0);
  const exclusive = useMemo(() => createExclusive(busyRef), []);

  /** 저장소의 최신 기록을 보고 줄마다 상태를 정합니다. */
  const classify = useCallback(
    async (src: DonationImportRow[], date: string | null) => {
      const ctx = { members, types: allTypes, defaultDate: hasDateColumn ? null : date, largeAmountThreshold: settings.largeAmountThreshold };
      // 1차: 초안을 만들고, 2차: 저장소의 기존 기록을 붙여 상태를 정합니다.
      const first = matchDonationRows(src, ctx);
      const dates = [...new Set(first.flatMap((r) => (r.draft ? [r.draft.date] : [])))];
      const stored = (await Promise.all(dates.map(readDay))).flat();
      // 같은 날짜·성도·종류 기록이 여러 건일 수 있어(별도 추가) 금액까지 같은 기록을 한 건씩 짝지어 "이미 저장"을 정합니다.
      // 첫 1건만 보면 같은 파일을 다시 불러올 때 금액이 다른 줄이 또 저장됩니다.
      const sameKey = (s: Donation, d: DonationDraft) => s.date === d.date && s.memberId === d.memberId && s.offeringTypeId === d.offeringTypeId;
      const unused = [...stored];
      const existing = first.map((r) => {
        const d = r.draft;
        if (!d) return undefined;
        const i = unused.findIndex((s) => sameKey(s, d) && s.amount === d.amount);
        return i >= 0 ? unused.splice(i, 1)[0] : stored.find((s) => sameKey(s, d));
      });
      return matchDonationRows(src, { ...ctx, existing });
    },
    [allTypes, members, settings.largeAmountThreshold, hasDateColumn],
  );

  /** 날짜 없는 자료는 날짜를 고르기 전까지 목록을 보여 주지 않고 저장도 막습니다. */
  const needsDate = rows !== null && !hasDateColumn && !defaultDate;

  // 파일이나 날짜가 바뀌면 다시 판정합니다.
  useEffect(() => {
    const id = ++requestRef.current;
    if (!rows || needsDate) return;
    void classify(rows, defaultDate).then(
      (m) => {
        if (id !== requestRef.current) return;
        setMatched(m);
        setLargeConfirmed(false);
        setError((e) => (e === READ_FAILED ? null : e));
      },
      () => {
        if (id !== requestRef.current) return;
        setMatched([]); // 앞 날짜로 만든 미리보기를 남기지 않습니다.
        setError(READ_FAILED);
      },
    );
  }, [rows, defaultDate, classify, needsDate]);

  const load = useCallback(async (name: string, read: () => Record<string, string>[] | Promise<Record<string, string>[]>) => {
    // 저장 중에 불러온 자료는 저장이 끝나며 지워지므로 받지 않습니다.
    if (busyRef.current) return;
    const id = ++loadRequestRef.current;
    setError(null);
    setResult(null);
    setFileName(name);
    setLoadId((n) => n + 1);
    // 이전 자료의 미리보기와 날짜는 새 자료에 이어 쓰지 않습니다.
    setMatched([]);
    setDefaultDate('');
    try {
      const raw = await read();
      if (id !== loadRequestRef.current) return; // 그사이 다른 파일·붙여넣기를 시작함
      if (raw.length === 0) throw new Error('가져올 행이 없습니다.');
      const { rows: parsed, hasDateColumn: hasDate } = normalizeDonationRows(raw);
      loadedRef.current = parsed.length;
      setHasDateColumn(hasDate);
      setRows(parsed);
    } catch (err) {
      if (id !== loadRequestRef.current) return;
      setRows(null);
      setMatched([]);
      setError((err as Error).message);
    }
  }, []);

  const onFile = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (file) await load(file.name, () => readImportFile(file));
    },
    [load],
  );
  const onPaste = useCallback((text: string) => load('붙여넣은 표', () => parsePastedDonations(text)), [load]);

  const errorCount = matched.filter((r) => r.status === 'ERROR').length;
  const toSave = matched.filter((r) => r.draft && r.status !== 'SAVED' && r.status !== 'ERROR');
  const largeRows = matched.filter((r) => r.large);
  const largeCount = largeRows.length;
  const dateError = fileDateError(matched);
  const canSave = !busy && rows !== null && !needsDate && errorCount === 0 && !dateError && toSave.length > 0 && (largeCount === 0 || largeConfirmed);

  // 연타로 두 번 저장되지 않도록 ref로 즉시 막습니다(상태 busy는 다음 렌더 뒤에야 바뀝니다).
  const confirm = useCallback(
    () =>
      exclusive(async () => {
        if (!rows || !canSave) return;
        setBusy(true);
        setError(null);
        try {
          // 저장 직전에 한 번 더 판정합니다(미리보기 뒤에 저장소가 바뀌었을 수 있음).
          const fresh = await classify(rows, defaultDate);
          if (fresh.some((r) => r.status === 'ERROR') || fileDateError(fresh)) {
            setMatched(fresh);
            setError('미리보기 이후 저장된 내역이 바뀌었습니다. 오류 항목을 확인한 뒤 다시 저장하세요. (아무것도 저장되지 않았습니다)');
            return;
          }
          const drafts: DonationDraft[] = fresh.filter((r) => r.draft && r.status !== 'SAVED').map((r) => r.draft as DonationDraft);
          if (drafts.length === 0) {
            setError('저장할 내역이 없습니다.');
            return;
          }
          // 한 파일(한 날짜)을 한 번에 저장합니다. 저장은 원자적이라 실패하면 아무것도 남지 않고, 복구하기가 파일 전체를 되돌립니다.
          const batch = await actions.saveBatch(drafts, 'SEPARATE', batchLabel(drafts, members));
          const total = batch.lines.reduce((s, l) => s + l.amount, 0);
          const removed = loadedRef.current - rows.length;
          const removedNote = removed > 0 ? ` 화면에서 제거한 ${removed}건은 저장하지 않았습니다.` : '';
          setResult(`${drafts.length}건 저장 완료 (합계 ${formatWon(total)}). 이미 있던 ${fresh.length - drafts.length}건은 건너뛰었습니다.${removedNote}`);
          setRows(null);
          setMatched([]);
          setLargeConfirmed(false);
        } catch (err) {
          setError(`저장 실패: ${(err as Error).message} (아무것도 저장되지 않았습니다)`);
        } finally {
          setBusy(false);
        }
      }),
    [exclusive, rows, canSave, classify, defaultDate, actions, members],
  );

  /** 오류 줄을 이번 불러오기에서 빼고 남은 줄을 다시 판정합니다(원본 파일은 그대로). */
  const removeRows = (rowNos: number[]) => {
    setError(null);
    setRows((prev) => prev && prev.filter((r) => !rowNos.includes(r.rowNo)));
  };
  const removeErrors = () => removeRows(matched.filter((r) => r.status === 'ERROR').map((r) => r.rowNo));

  const summary = useMemo(
    () => ({
      save: toSave.length,
      saved: matched.filter((r) => r.status === 'SAVED').length,
      warn: matched.filter((r) => r.status === 'WARN').length,
      err: errorCount,
    }),
    [matched, toSave.length, errorCount],
  );

  return {
    fileName,
    loadId,
    hasPreview: rows !== null,
    hasDateColumn,
    needsDate,
    defaultDate,
    setDefaultDate,
    preview: matched.map((r) => ({ ...r, statusLabel: STATUS_LABEL[r.status] })),
    summary,
    largeCount,
    largeRows,
    largeConfirmed,
    setLargeConfirmed,
    canSave,
    dateError,
    error,
    result,
    busy,
    onFile,
    onPaste,
    confirm,
    removeErrors,
    removeRow: (rowNo: number) => removeRows([rowNo]),
    downloadTemplate: () => downloadText(donationTemplateCsv(), '헌금_불러오기_양식.csv', 'text/csv;charset=utf-8'),
    close: onDone,
  };
}
