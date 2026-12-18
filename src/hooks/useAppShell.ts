import { useCallback, useEffect, useRef, useState } from 'react';
import { demoClearButton, useDemoActive, useDemoCreating } from '../services/demo/demoState';
import { useDonationYears } from '../contexts/DonationContext';
import { useSettings, useSettingsActions, useSettingsSelector } from '../contexts/SettingsContext';
import { interruptedRestore, unfinishedNotice, type RestoreMarker } from '../services/backup/streamRestore';
import { buildAutoBackup, PERIODIC_BACKUP_INTERVAL_MS, runPeriodicBackup } from '../services/backup/autoBackupService';
import { saveBackupFile } from '../services/backup/backupService';
import { isRestoring, useRestoring } from '../services/backup/backupBusy';
import { formatDateTime } from '../services/domain/dates';
import { KEYS, manualDirtyYears } from '../services/storage/storageService';
import { allowed } from '../services/auth/access';
import { onBeforeSignOut, setClosingNotice, useClosingNotice } from '../services/auth/closing';
import type { Action } from '../services/auth/roles';
import { desktop } from '../services/desktopBridge';
import { hasUnsavedChanges } from './unsavedChanges';
import { useStored } from './useStored';

export type PageKey = 'input' | 'members' | 'offerings' | 'reports' | 'settings' | 'admin' | 'accountLog' | 'help';

const PAGES: { key: PageKey; label: string }[] = [
  { key: 'input', label: '헌금 입력' },
  { key: 'reports', label: '보고서' },
  { key: 'members', label: '성도 정보' },
  { key: 'offerings', label: '헌금 종류' },
  { key: 'settings', label: '설정 정보' },
  { key: 'admin', label: '관리' },
  { key: 'accountLog', label: '계정 기록' },
  { key: 'help', label: '설명서' },
];

/** 메뉴(페이지)마다 필요한 권한. 설정은 모두에게 열리고(화면 안에서 역할별로 줄임), 나머지는 역할 표(roles.ts)를 따릅니다(설명서는 열람자 제외). */
const PAGE_ACTION: Record<PageKey, Action | null> = { input: 'donation:write', reports: 'report:summary', members: 'catalog:edit', offerings: 'catalog:edit', settings: null, admin: 'admin:tab', accountLog: 'admin:tab', help: 'help:read' };
// 관리·계정 기록 탭은 계정이 있는 PC앱에만 있습니다(브라우저 시연 모드는 관리자와 같은 권한이지만 계정이 없음).
export const pageAllowed = (key: PageKey): boolean => ((key === 'admin' || key === 'accountLog') && !desktop() ? false : PAGE_ACTION[key] === null || allowed(PAGE_ACTION[key]));
/** 지금 역할이 볼 수 있는 메뉴 */
export const visiblePages = (): typeof PAGES => PAGES.filter((p) => pageAllowed(p.key));

export function useAppNav() {
  const [page, setRawPage] = useState<PageKey>(() => visiblePages()[0]?.key ?? 'settings');
  // 저장하지 않은 입력이 있는 화면을 떠나려 하면 옮길 메뉴를 쥐고 먼저 묻습니다(화면을 옮기면 입력이 사라지므로).
  const [leaveTo, setLeaveTo] = useState<PageKey | null>(null);
  // 허용되지 않은 페이지로는 이동하지 않고, 어떻게든 들어오더라도 그리지 않고 첫 메뉴로 돌립니다(직접 여는 경로 차단).
  const setPage = (key: PageKey): void => {
    if (!pageAllowed(key)) return;
    if (key !== page && hasUnsavedChanges()) return setLeaveTo(key);
    setRawPage(key);
  };
  return {
    page: pageAllowed(page) ? page : (visiblePages()[0]?.key ?? 'settings'),
    setPage,
    leaveTo,
    confirmLeave: () => {
      if (leaveTo && pageAllowed(leaveTo)) setRawPage(leaveTo);
      setLeaveTo(null);
    },
    cancelLeave: () => setLeaveTo(null),
  };
}

/**
 * Electron 자동 백업 연동
 * - 종료 직전 main의 요청에 백업 내용을 응답
 * - 시작 시 지난 종료의 자동 백업 결과를 반영(성공 → 마지막 백업 시각 갱신, 실패 → 경고)
 */
export type AutoSaveStatus = { state: 'saving' } | { state: 'done'; at: string } | null;

export function useAutoBackupBridge(): { failures: (string | null)[]; closing: boolean; loggingOut: boolean; skipBackup(): void; autoSave: AutoSaveStatus } {
  const settings = useSettings();
  const loaded = useSettingsSelector((s) => s.loaded);
  const { markBackupDone, update } = useSettingsActions();
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  // 종류마다 따로 둡니다: 한 칸에 두면 나중 것이 앞의 것을 덮습니다.
  const [periodicFailure, setPeriodicFailure] = useState<string | null>(null);
  const [closeFailure, setCloseFailure] = useState<string | null>(null);
  const [autoSave, setAutoSave] = useState<AutoSaveStatus>(null);
  // 종료 중 자동 백업을 만드는 동안 true: 화면을 덮는 안내를 보여 주고 백업이 끝나면 앱이 종료됩니다(잠금 화면도 같은 값을 읽음).
  const closing = useClosingNotice();
  // 로그아웃 전 종료 백업을 만드는 동안 true(화면을 덮는 안내)
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    const api = desktop();
    if (!api) return;
    const offRequest = api.onBackupRequest(async ({ discardUnsaved }) => {
      // 백업 파일 확인·복원 중에는 창을 닫지 않습니다(main이 '복원하고 있습니다' 안내만 띄움).
      if (isRestoring()) return { blocked: true as const };
      // 저장하지 않은 입력이 있으면 백업 전에 main이 닫을지 묻습니다(창의 X를 잘못 눌러 입력을 잃지 않게).
      if (!discardUnsaved && hasUnsavedChanges()) return { unsaved: true as const };
      setClosingNotice(true);
      return buildAutoBackup();
    });
    const offCancel = api.onBackupCancelled(() => setClosingNotice(false));
    return () => {
      offRequest();
      offCancel();
    };
  }, []);

  // 앱을 쓰는 동안 변경이 있으면 10분마다 백업합니다(진행은 작은 표시로 알림)(종료 때 한 번뿐이면 비정상 종료 시 그날 입력분을 잃을 수 있음).
  useEffect(() => {
    if (!desktop() || !loaded) return;
    let hideTimer: number | undefined;
    const tick = async (): Promise<void> => {
      setAutoSave({ state: 'saving' });
      try {
        const res = await runPeriodicBackup(settingsRef.current);
        if (res) {
          // 바뀐 연도만 담은 10분 백업은 '마지막 전체 백업' 시각을 바꾸지 않습니다. 바뀐 연도를 몰라 전체를 담았을 때만 갱신합니다.
          if (res.full) await markBackupDone().catch((e) => console.error('백업 시각 기록 실패', e)); // 파일은 저장됐으므로 실패로 알리지 않습니다.
          setPeriodicFailure(null);
          setAutoSave({ state: 'done', at: new Date().toISOString() });
          window.clearTimeout(hideTimer);
          hideTimer = window.setTimeout(() => setAutoSave(null), 6000); // 완료 표시는 잠시 보여 주고 사라집니다.
        } else {
          setAutoSave(null); // 변경이 없어 할 일이 없었음
        }
      } catch (e) {
        setAutoSave(null);
        setPeriodicFailure(`주기 백업에 실패했습니다 (${formatDateTime(new Date().toISOString())}): ${e instanceof Error ? e.message : String(e)}`);
      }
    };
    const timer = window.setInterval(() => void tick(), PERIODIC_BACKUP_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(hideTimer);
    };
  }, [loaded, markBackupDone]);

  useEffect(() => {
    const api = desktop();
    if (!api || !loaded) return;
    void (async () => {
      const status = await api.getAutoBackupStatus();
      if (!status) return;
      if (status.ok) {
        const last = settingsRef.current.lastBackupAt;
        // 정상적으로 성공한 종료 백업 시각만 남깁니다(실패·백업 없이 종료는 ok가 아님). 종료 백업은 전체이므로 더 새로우면 전체 백업 시각도 함께, 한 번에 씁니다.
        await update({ lastCloseBackupAt: status.at, ...(!last || status.at > last ? { lastBackupAt: status.at } : {}) });
      } else {
        setCloseFailure(`지난 종료 시 자동 백업에 실패했습니다 (${formatDateTime(status.at)}): ${status.error ?? '알 수 없는 오류'}`);
      }
      await api.ackAutoBackupStatus();
    })();
  }, [loaded, update]);

  // 로그아웃 직전 종료 백업: 창을 닫을 때와 같은 파일(backup_*)을 만들어, 로그아웃한 뒤 닫아도 그날 입력이 백업에 남게 합니다.
  // 저장하지 않은 입력은 로그아웃하면 어차피 사라지므로 묻지 않습니다. 복원 중에는 화면이 막혀 있어 로그아웃할 수 없습니다.
  useEffect(() => {
    if (!desktop()) return;
    return onBeforeSignOut(async () => {
      if (isRestoring()) return null;
      setLoggingOut(true);
      try {
        if (!(await buildAutoBackup())) return null; // 바뀐 것이 없으면 만들지 않습니다.
        const at = new Date().toISOString();
        const last = settingsRef.current.lastBackupAt;
        await update({ lastCloseBackupAt: at, ...(!last || at > last ? { lastBackupAt: at } : {}) }).catch((e) => console.error('백업 시각 기록 실패', e)); // 파일은 저장됐습니다.
        return null;
      } catch (e) {
        // 변경 표시는 백업이 끝나야 내려가므로 남아 있고, 다음에 닫을 때 다시 백업합니다.
        return `로그아웃 전 자동 백업에 실패했습니다: ${e instanceof Error ? e.message : String(e)} 데이터는 그대로 저장되어 있습니다.`;
      } finally {
        setLoggingOut(false);
      }
    });
  }, [update]);

  const skipBackup = useCallback(() => desktop()?.skipBackup(), []);
  return { failures: [periodicFailure, closeFailure], closing, loggingOut, skipBackup, autoSave };
}

const MANUAL_BACKUP_DAYS = 30;
/**
 * 가장 최근 연도를 직접 저장한 백업(암호를 건 백업 파일)이 없거나 30일이 지났으면 권고 문구, 아니면 null.
 * 자동 백업은 이 PC의 열쇠로 잠겨 PC가 고장 나면 함께 못 쓰므로, 자동 백업이 있어도 직접 백업을 권합니다.
 */
export function manualBackupReminder(year: string, lastAt: string | undefined, now: number): string | null {
  if (!lastAt) return `${year}년 헌금을 백업 파일로 직접 저장한 적이 없습니다. 자동 백업은 이 PC에서만 열리므로, 설정에서 백업 파일을 저장해 USB 등에 보관하세요.`;
  const days = Math.floor((now - Date.parse(lastAt)) / 86_400_000);
  return days >= MANUAL_BACKUP_DAYS ? `${year}년 백업 파일을 마지막으로 직접 저장한 지 ${days}일 지났습니다. 설정에서 백업 파일을 새로 저장해 USB 등에 보관하세요.` : null;
}

/**
 * 지난 연도 가운데 직접 저장한 파일이 지금 내용을 다 담지 않은 해가 있으면 권고 문구, 아니면 null.
 * 해가 바뀌면 최근 연도만 봐서는 지난해 12월에 백업한 뒤 입력한 내용을 놓칩니다. changed(직접 백업 뒤 바뀐 연도)는 나중에 생긴 기록이라,
 * 그 전에 저장한 파일은 그 해가 끝나기 전에 저장했는지로도 판단합니다.
 */
export function pastYearsReminder(years: readonly string[], manualBackupAt: Readonly<Record<string, string>>, changed: readonly string[]): string | null {
  const latest = [...years].sort().pop();
  const stale = years.filter((y) => y !== latest && (!manualBackupAt[y] || changed.includes(y) || new Date(manualBackupAt[y]).getFullYear() <= Number(y))).sort();
  return stale.length ? `지난 연도(${stale.join(', ')}년)의 백업 파일이 없거나, 저장한 뒤에 내용이 바뀌었을 수 있습니다. 설정에서 그 연도의 백업 파일을 저장해 USB 등에 보관하세요.` : null;
}

/** 끊긴 복원·시연 데이터 만들기가 남긴 표시의 안내 문구(없으면 null) */
function unfinishedText(m: RestoreMarker | null, error: boolean): string | null {
  if (error) return '지난 복원이 끝까지 되었는지 확인하지 못했습니다. 필요하면 설정에서 같은 백업 파일로 다시 복원하세요.';
  if (!m) return null;
  if (m.kind === 'demo') return `시연 데이터 생성이 끝나지 않고 중단되었습니다(${formatDateTime(m.startedAt)}). 설정에서 ${demoClearButton()}로 정리하세요.`;
  return `복원이 끝나지 않고 중단되었습니다(${formatDateTime(m.startedAt)}). ${unfinishedNotice(m)}`;
}

/** 백업 권고와 경고 배너 */
export function useBackupReminder(failures: readonly (string | null)[], goSettings: () => void) {
  const settings = useSettings();
  const loaded = useSettingsSelector((s) => s.loaded);
  const { markBackupDone } = useSettingsActions();
  const years = useDonationYears();
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  // 시연 중에는 백업을 권하지 않고 [지금 백업]도 없습니다(시연 데이터는 백업하지 않음).
  const demoActive = useDemoActive();
  const demoCreating = useDemoCreating() !== null;
  const demoBlocked = demoActive || demoCreating;
  const changed = useStored(KEYS.manualDirtyYears, manualDirtyYears);
  const changedYears = changed.error ? years : (changed.value ?? []); // 확인하지 못했으면 바뀐 것으로 보고 백업을 권합니다.
  // 끊긴 복원: 저장소의 표시를 그대로 따라갑니다(다시 복원하거나 초기화하면 사라짐). 복원하는 동안과 시연 데이터를 만드는 동안의 표시는 정상입니다.
  const restoring = useRestoring();
  const marker = useStored(KEYS.restoreMarker, interruptedRestore);
  const unfinished = restoring || demoCreating ? null : unfinishedText(marker.value ?? null, marker.error);

  let advice: string | null = null;
  if (!demoBlocked && desktop() && allowed('backup:create') && loaded && years.length > 0) {
    // 직접 백업은 한 해씩 저장하므로, 가장 최근 연도는 백업 시각으로, 지난 연도는 저장한 뒤 바뀌었는지로 판단합니다(헌금이 없으면 백업할 연도가 없어 권하지 않음).
    const latestYear = [...years].sort().pop()!;
    advice = [manualBackupReminder(latestYear, settings.manualBackupAt[latestYear], Date.now()), pastYearsReminder(years, settings.manualBackupAt, changedYears)].filter(Boolean).join(' ') || null;
  }

  // 급한 것부터 하나씩 보여 줍니다. [닫기]는 지금 보이는 문구만 닫습니다(백업 권고를 닫았다고 나중의 실패까지 숨기지 않게).
  const errors = [unfinished, ...failures].filter((t): t is string => !!t);
  const text = [...errors, ...(advice ? [advice] : [])].find((t) => !dismissed.includes(t)) ?? null;
  const tone: 'warn' | 'error' = text && errors.includes(text) ? 'error' : 'warn';
  const dismiss = useCallback(() => text && setDismissed((d) => [...d, text]), [text]);

  const backupNow = useCallback(async () => {
    // 데스크톱 앱의 직접 백업은 사용자가 정한 암호가 필요하므로 설정 정보의 [백업 파일 저장]으로 안내합니다.
    if (desktop()) return goSettings();
    setBusy(true);
    try {
      // 'backup_날짜_시각'은 종료 백업 이름이라 오래된 것이 정리되므로(최근 10개+달마다 1개만 남김) 직접 백업은 다른 이름으로 저장합니다.
      await saveBackupFile('backup_manual');
      await markBackupDone();
      dismiss();
    } catch {
      // 저장 창에서 취소했거나 저장에 실패하면 백업한 것으로 기록하지 않고 안내 배너를 그대로 둡니다.
    } finally {
      setBusy(false);
    }
  }, [markBackupDone, goSettings, dismiss]);

  return { visible: !!text, text, tone, busy, canBackup: !demoBlocked, backupNow, dismiss };
}
