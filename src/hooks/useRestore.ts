import { useCallback, useEffect, useState, type ChangeEvent, type Dispatch, type SetStateAction } from 'react';
import { reportReadFailure } from '../services/errorMessage';
import { autoBackupLabel, formatDateTime } from '../services/domain/dates';
import { decryptedBackup, interruptedRestore, isNdjsonFile, payloadBackup, restoreFromFile, scanBackupFile, planFor, unfinishedNotice, yearRowsOf, type BackupScan, type ReadableBackup } from '../services/backup/streamRestore';
import { setRestoreProgress, withCheckingBackup, withRestoring } from '../services/backup/backupBusy';
import { countYearDonations } from '../services/storage/storageService';
import { parseAndValidateBackup } from '../services/backup/validation';
import { desktop, type SavedFileInfo } from '../services/desktopBridge';
import type { MergePlan, RestoreOverwrite } from '../services/backup/mergeRules';
import { useReloadAllData } from './useReloadAllData';

type Message = { kind: 'error' | 'info'; text: string } | null;

interface RestoreCandidate {
  /** 검증을 마친 줄 단위 백업과 그 요약(예전 한 덩어리 JSON도 payloadBackup으로 감싼 것) */
  stream: { file: ReadableBackup; scan: BackupScan };
  fileName: string;
  migratedFrom: number | null;
  summary: string;
  /** 성도·헌금 종류 합치기 결과 안내(없으면 빈 문자열) */
  mergeNotice: string;
  /** 백업 파일에 들어 있는 연도와 그 연도의 헌금 건수 */
  yearRows: { year: string; count: number }[];
  /** 전체 복원(고른 종료 자동 백업으로 현재 데이터를 모두 지우고 교체) */
  full?: boolean;
}

/** 복원이 아무리 빨리 끝나도 덮개(조작 막기)를 보여 두는 최소 시간 */
const RESTORE_MIN_MS = 5000;

/** 성도·헌금 종류 합치기 결과 안내문(다른 PC의 백업이면 같은 성도·종류를 현재 데이터와 대응시킴) */
function mergeNoticeOf(plan: MergePlan): string {
  const parts: string[] = [];
  if (plan.memberIdMap.size + plan.typeIdMap.size > 0) parts.push(`현재 데이터와 같은 성도 ${plan.memberIdMap.size}명·헌금 종류 ${plan.typeIdMap.size}개는 기존 항목에 연결됩니다.`);
  if (plan.addMembers.length + plan.addTypes.length > 0) parts.push(`새로 추가되는 항목: 성도 ${plan.addMembers.length}명·헌금 종류 ${plan.addTypes.length}개.`);
  if (plan.sameNameAdded > 0) parts.push(`새로 추가되는 성도 중 ${plan.sameNameAdded}명은 현재 데이터에 이름이 같은 성도가 있습니다(연락처 뒷4자리가 달라 같은 사람으로 보지 않음). 같은 사람이면 복원 후 성도 화면에서 확인해 주세요.`);
  return parts.join(' ');
}

/** 복원이 끝나지 않은 연도가 남아 있으면 결과 문구 뒤에 붙일 안내(읽지 못하면 다음 시작 때 알리므로 빈 문자열) */
const unfinishedText = (): Promise<string> =>
  interruptedRestore().then(
    (m) => (m ? ` ${unfinishedNotice(m)}` : ''),
    () => '',
  );

/**
 * 설정 화면의 백업 파일 복원(전체·연도별): 파일 검사 → 암호 입력 → 확인 창 → 복원 실행.
 * 진행 중 표시(busy)·안내(message)·시연 중 막기(backupBlocked)는 설정 화면이 쥐고 있어 받아 씁니다.
 */
export function useRestore({ backupBlocked, setBusy, setMessage }: { backupBlocked: boolean; setBusy: Dispatch<SetStateAction<boolean>>; setMessage: Dispatch<SetStateAction<Message>> }) {
  const reloadAll = useReloadAllData();
  const [restore, setRestore] = useState<RestoreCandidate | null>(null);
  // 복원 창의 '성도/헌금 종류도 백업 내용으로 덮어쓰기' 선택(창을 열 때마다 꺼진 상태로 시작)
  const [restoreOverwrite, setRestoreOverwrite] = useState<RestoreOverwrite>({});
  useEffect(() => setRestoreOverwrite({}), [restore]);
  const [restoreYearPick, setRestoreYearPick] = useState('');
  const restoreYear = restore?.yearRows.some((r) => r.year === restoreYearPick) ? restoreYearPick : (restore?.yearRows[restore.yearRows.length - 1]?.year ?? '');
  // 암호가 필요한 백업 파일을 선택했을 때 암호 입력 창
  const [restorePw, setRestorePw] = useState<{ file: File; input: string; error: string } | null>(null);

  /** 자동 백업(.json.gz)은 압축을 풀어서, 그 외(.json)는 그대로 읽습니다. */
  const readBackupText = (file: File): Promise<string> =>
    /\.gz$/i.test(file.name) ? new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))).text() : file.text();

  /**
   * 줄 단위 백업 검사: 파일째 읽지 않고 흘려 읽으며 검증합니다(큰 백업도 메모리가 작음). source는 읽을 내용(암호화한 파일이면 main이 풀어 주는 래퍼).
   * 데스크톱 앱은 체크섬을 main의 내장 기능으로 먼저 확인합니다(큰 파일에서 화면 쪽 계산보다 훨씬 빠름). 실패 사유를 돌려주고, 통과하면 복원 창을 엽니다.
   */
  const checkStreamBackup = useCallback(async (file: File | string, source: ReadableBackup, password?: string, fileName = typeof file === 'string' ? file : file.name, full = false): Promise<string | null> => {
    setBusy(true);
    try {
      const checked = (await desktop()?.verifyBackupFile?.(file, password)) ?? null;
      if (checked) return checked;
      const scan = await scanBackupFile(source, { hashChecked: checked === '', onMonth: (n) => setRestoreProgress({ done: n, total: 0 }) });
      if (!scan.ok) return scan.error;
      setMessage(null);
      setRestore({
        mergeNotice: full ? '' : mergeNoticeOf(await planFor(scan)),
        stream: { file: source, scan },
        fileName,
        full,
        migratedFrom: null,
        summary: `백업 일시 ${formatDateTime(scan.exportedAt ?? '')} · 성도 ${scan.members.length}명 · 헌금 종류 ${scan.offeringTypes.length}개 · 헌금 내역 ${Object.values(scan.yearCounts).reduce((s, n) => s + n, 0)}건`,
        yearRows: yearRowsOf(scan),
      });
      return null;
    } catch (err) {
      return (err as Error).message;
    } finally {
      setBusy(false);
    }
  }, [setBusy, setMessage]);

  const onRestoreFile = useCallback(async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || backupBlocked) return;
    try {
      // 확인하는 동안 화면 전체를 덮어 막고 진행(확인한 달 수)을 보여 줍니다. 암호를 물어야 하면 여기서 끝나 덮개가 닫힙니다.
      await withCheckingBackup(async () => {
      setRestoreYearPick('');
      setMessage(null);
      // 암호화한 백업(.slbk): 자동 백업은 이 PC의 키로 바로 풀고, 직접 백업은 암호를 물어봅니다. 화면은 키를 모르고 main이 풀어 줍니다.
      const api = desktop();
      const info = api ? await api.inspectBackupFile(file) : null;
      if (info?.error) return setMessage({ kind: 'error', text: `복원 불가: ${info.error.replace(/^백업 파일 검증 실패: /, '')}` });
      if (api && info?.kind === 'password') {
        setMessage(null);
        return setRestorePw({ file, input: '', error: '' });
      }
      if (api && info?.kind === 'pc') {
        const fail = await checkStreamBackup(file, decryptedBackup(api, file));
        if (fail) setMessage({ kind: 'error', text: `복원 불가: ${fail}` });
        return;
      }
      if (await isNdjsonFile(file)) {
        const fail = await checkStreamBackup(file, file);
        if (fail) setMessage({ kind: 'error', text: `복원 불가: ${fail}` });
        return;
      }
      const res = await parseAndValidateBackup(await readBackupText(file));
      if (!res.ok) return setMessage({ kind: 'error', text: `복원 불가: ${res.error}` });
      // 예전 형식도 줄 단위 백업처럼 감싸 같은 복원(restoreFromFile)을 씁니다. 체크섬은 위에서 확인했습니다.
      const source = payloadBackup(res.envelope);
      const scan = await scanBackupFile(source, { hashChecked: true });
      if (!scan.ok) return setMessage({ kind: 'error', text: `복원 불가: ${scan.error}` });
      const donationCount = Object.values(scan.yearCounts).reduce((s, n) => s + n, 0);
      // 다른 PC의 백업이면 같은 성도·헌금 종류를 현재 데이터와 대응시키므로, 그 결과를 미리 알려 줍니다.
      const plan = await planFor(scan);
      setMessage(null);
      setRestore({
        mergeNotice: mergeNoticeOf(plan),
        stream: { file: source, scan },
        fileName: file.name,
        migratedFrom: res.migratedFrom,
        summary: `백업 일시 ${formatDateTime(res.envelope.exportedAt)} · 성도 ${scan.members.length}명 · 헌금 종류 ${scan.offeringTypes.length}개 · 헌금 내역 ${donationCount}건`,
        yearRows: yearRowsOf(scan),
      });
      });
    } catch (err) {
      // 손상된 압축 파일 등 읽는 중의 오류: '확인하고 있습니다' 문구가 남지 않게 사유를 알립니다.
      setMessage({ kind: 'error', text: `복원 불가: ${(err as Error).message}` });
    }
  }, [backupBlocked, checkStreamBackup, setMessage]);

  // [백업 파일 복원]을 누르면 먼저 복원 방식(전체/연도별)을 고릅니다. 전체 복원은 데스크톱 앱이 보관 중인 종료 전체 백업 가운데 하나를 씁니다(가장 최근 것이 이미 잘못된 내용일 수 있어 날짜로 고름).
  const [restoreChoiceOpen, setRestoreChoiceOpen] = useState(false);
  const [autoBackups, setAutoBackups] = useState<SavedFileInfo[] | undefined>(undefined); // 최근 것부터, undefined = 확인 중
  const [autoFailed, setAutoFailed] = useState(false); // 폴더를 읽지 못함('없음'과 구별)
  const [autoPick, setAutoPick] = useState('');
  const auto = autoBackups?.find((b) => b.path === autoPick) ?? autoBackups?.[0];
  const openRestoreChoice = useCallback(() => {
    if (backupBlocked) return;
    setRestoreChoiceOpen(true);
    setAutoBackups(undefined);
    setAutoFailed(false);
    setAutoPick('');
    void (desktop()?.listAutoBackups() ?? Promise.resolve([])).then(setAutoBackups, () => setAutoFailed(true));
  }, [backupBlocked]);
  const startFullRestore = useCallback(async () => {
    const api = desktop();
    if (!api || !auto || backupBlocked) return;
    setRestoreChoiceOpen(false);
    try {
      await withCheckingBackup(async () => {
        setMessage(null);
        const info = await api.inspectBackupFile(auto.path);
        const fail = info?.error ? info.error.replace(/^백업 파일 검증 실패: /, '') : await checkStreamBackup(auto.path, decryptedBackup(api, auto.path), undefined, auto.name, true);
        if (fail) setMessage({ kind: 'error', text: `복원 불가: ${fail}` });
      });
    } catch (err) {
      setMessage({ kind: 'error', text: `복원 불가: ${(err as Error).message}` });
    }
  }, [auto, backupBlocked, checkStreamBackup, setMessage]);

  /** 암호 입력 창의 [확인]: 틀리면 창에 사유를 보여 주고, 맞으면 복원 창으로 넘어갑니다(암호는 복원할 때 파일을 다시 읽으려고 래퍼 안에만 둡니다). */
  const confirmRestorePassword = useCallback(async () => {
    const api = desktop();
    if (!api || !restorePw || !restorePw.input) return;
    const { file, input } = restorePw;
    setRestorePw(null); // 확인하는 동안은 암호 창을 닫고 덮개만 보여 줍니다(틀리면 사유와 함께 다시 엶).
    const fail = await withCheckingBackup(() => checkStreamBackup(file, decryptedBackup(api, file, input), input));
    if (fail) setRestorePw({ file, input: '', error: fail.replace(/^백업 파일 검증 실패: /, '') });
  }, [restorePw, checkStreamBackup]);

  // 확인 창에 보여 줄 현재 데이터의 그 연도 건수(잘못된 파일을 선택했는지 알아보기 쉽게). 세는 동안 null
  const [currentYearCount, setCurrentYearCount] = useState<number | null>(null);
  useEffect(() => {
    setCurrentYearCount(null);
    if (!restore || !restoreYear) return;
    let alive = true;
    void countYearDonations(restoreYear)
      .then((n) => alive && setCurrentYearCount(n))
      .catch(reportReadFailure('현재 헌금 건수를'));
    return () => {
      alive = false;
    };
  }, [restore, restoreYear]);

  const confirmRestore = useCallback(async () => {
    if (!restore) return;
    const full = !!restore.full;
    if (!full && !restoreYear) return setMessage({ kind: 'error', text: '이 백업 파일에는 복원할 헌금 내역(연도)이 없습니다.' });
    const picked = full ? restore.yearRows.map((r) => r.year) : [restoreYear];
    const count = restore.yearRows.filter((r) => picked.includes(r.year)).reduce((n, r) => n + r.count, 0);
    const log = desktop()?.logRestore;
    log?.({ stage: 'start', file: restore.fileName, years: picked, count, current: currentYearCount ?? undefined });
    setRestore(null); // 복원 창을 먼저 닫아 덮개만 남깁니다(Esc로 창이 닫히거나 포커스가 창에 갇히지 않게).
    setBusy(true);
    try {
      // 복원과 화면 다시 불러오기를 모두 덮개 아래에서 하고, 빨리 끝나도 덮개는 최소 5초 보여 줍니다(실패하면 바로 알림).
      const result = await withRestoring(async () => {
        const [r] = await Promise.all([
          (async () => {
            const res = await restoreFromFile(restore.stream.file, restore.stream.scan, picked, restoreOverwrite, full);
            await reloadAll();
            return res;
          })(),
          new Promise((resolve) => window.setTimeout(resolve, RESTORE_MIN_MS)),
        ]);
        return r;
      });
      log?.({ stage: 'done', file: restore.fileName, years: picked, count, addedMembers: result.addedMembers, addedTypes: result.addedTypes });
      if (full) return setMessage({ kind: 'info', text: `전체 복원을 마쳤습니다. (${autoBackupLabel(restore.fileName)} 백업 · 성도 ${result.addedMembers}명 · 헌금 ${count.toLocaleString('ko-KR')}건)` });
      const unfinished = await unfinishedText(); // 앞서 끊긴 복원의 다른 연도가 남았을 때
      setMessage({
        kind: unfinished ? 'error' : 'info',
        text: `${restoreYear}년 헌금 ${count.toLocaleString('ko-KR')}건을 복원했습니다. 다른 연도는 그대로입니다. 새로 추가된 성도 ${result.addedMembers}명·헌금 종류 ${result.addedTypes}개.${result.updatedMembers + result.updatedTypes > 0 ? ` 백업 내용으로 덮어쓴 성도 ${result.updatedMembers}명·헌금 종류 ${result.updatedTypes}개.` : ''}${restore.migratedFrom ? ` (v${restore.migratedFrom} → v2 자동 변환)` : ''}${unfinished}`,
      });
    } catch (err) {
      log?.({ stage: 'fail', file: restore.fileName, years: picked, error: (err as Error).message });
      setMessage({ kind: 'error', text: `복원 실패: ${(err as Error).message}${await unfinishedText()}` });
    } finally {
      setBusy(false);
    }
  }, [restore, restoreYear, restoreOverwrite, currentYearCount, reloadAll, setBusy, setMessage]);

  return {
    onRestoreFile,
    restoreChoiceOpen,
    openRestoreChoice,
    closeRestoreChoice: () => setRestoreChoiceOpen(false),
    /** 전체 복원에 쓸 수 있는 종료 자동 백업(최근 것부터, undefined = 확인 중) */
    autoBackups: autoBackups?.map((b) => ({ path: b.path, label: autoBackupLabel(b.name) })),
    autoFailed,
    autoPicked: auto?.path ?? '',
    setAutoPick,
    startFullRestore,
    restorePw,
    setRestorePwInput: (input: string) => setRestorePw((r) => (r ? { ...r, input } : r)),
    confirmRestorePassword,
    cancelRestorePassword: () => setRestorePw(null),
    restore,
    confirmRestore,
    cancelRestore: () => setRestore(null),
    restoreOverwrite,
    setRestoreOverwrite,
    restoreYearOptions: restore?.yearRows ?? [],
    restoreYear,
    setRestoreYear: setRestoreYearPick,
    currentYearCount,
  };
}
