import { useCallback, useMemo, useState } from 'react';
import { useDonationYears } from '../contexts/DonationContext';
import { useMembers } from '../contexts/MemberContext';
import { useOfferingTypes } from '../contexts/OfferingTypeContext';
import { DEFAULT_OFFERING_TYPES } from '../services/domain/offeringDefaults';
import { useSettings, useSettingsActions } from '../contexts/SettingsContext';
import type { AppTheme, FontScale, PrintTheme } from '../contexts/types';
import { PRINT_THEME_OPTIONS, THEME_OPTIONS } from '../services/theme';
import { formatDateTime } from '../services/domain/dates';
import { isCompleteYearBackup, saveBackupFile } from '../services/backup/backupService';
import { isPeriodicBackupRunning } from '../services/backup/autoBackupService';
import { desktop } from '../services/desktopBridge';
import { useAppUpdate } from './useAppUpdate';
import { useDemoAndReset } from './useDemoAndReset';
import { useRestore } from './useRestore';

export function useSettingsPage() {
  const settings = useSettings();
  const { update, markBackupDone } = useSettingsActions();
  const years = useDonationYears();
  // 성도·헌금 내역이 없고 헌금 종류도 기본값 그대로면 복구할 것이 없으므로 전체 초기화를 쓸 수 없습니다.
  const offeringTypes = useOfferingTypes();
  const typesChanged = useMemo(() => {
    const strip = (t: { name: string; displayArea: string; quickAmounts: number[]; sortOrder: number; isActive: boolean }) =>
      JSON.stringify([t.name, t.displayArea, t.quickAmounts, t.sortOrder, t.isActive]);
    const cur = [...offeringTypes].sort((a, b) => a.sortOrder - b.sortOrder).map(strip);
    return cur.length !== DEFAULT_OFFERING_TYPES.length || cur.some((c, i) => c !== strip(DEFAULT_OFFERING_TYPES[i]));
  }, [offeringTypes]);
  const members = useMembers();
  // 시연 데이터는 성도·헌금이 하나도 없을 때만 만들 수 있습니다(demoService의 hasAnyData와 같은 조건).
  const hasMembersOrDonations = members.length > 0 || years.length > 0;
  const hasData = hasMembersOrDonations || typesChanged;

  const [message, setMessage] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const [backupYearPick, setBackupYearPick] = useState('');
  const backupYear = years.includes(backupYearPick) ? backupYearPick : (years[years.length - 1] ?? '');
  const [busy, setBusy] = useState(false);
  const [backupProgress, setBackupProgress] = useState<{ done: number; total: number } | null>(null);
  const [backupOpen, setBackupOpen] = useState(false);
  // 직접 백업 암호(데스크톱 앱). 앱은 암호를 저장하지 않으며, 창을 닫거나 저장하면 지웁니다.
  const [backupPassword, setBackupPassword] = useState('');
  const [backupPassword2, setBackupPassword2] = useState('');
  const isDesktop = !!desktop();
  // 시연 데이터 생성·제거와 전체 초기화(useDemoAndReset.ts). 시연 중이거나 만드는 동안에는 백업·복원·자동 백업을 쓸 수 없습니다.
  const danger = useDemoAndReset({ setBusy, setMessage, hasData, hasMembersOrDonations });
  const { demoActive, demoCreating } = danger;
  const backupBlocked = demoActive || demoCreating;
  // 프로그램 업데이트(useAppUpdate.ts)
  const appUpdateApi = useAppUpdate();

  // 10분 백업이 저장 중일 때 끄려고 하면 끄지 않고 안내창을 띄웁니다(체크 상태는 그대로).
  const [periodicBusyOpen, setPeriodicBusyOpen] = useState(false);
  const toggleAutoBackup = useCallback(
    (v: boolean) => {
      if (backupBlocked) return;
      if (!v && isPeriodicBackupRunning()) return setPeriodicBusyOpen(true);
      void update({ autoBackupEnabled: v });
    },
    [update, backupBlocked],
  );

  const backupNow = useCallback(async () => {
    if (backupBlocked) return;
    if (!backupYear) return setMessage({ kind: 'error', text: '백업할 연도가 없습니다. 헌금 내역이 있는 연도만 백업할 수 있습니다.' });
    if (isDesktop && backupPassword.length < 6) return setMessage({ kind: 'error', text: '백업 암호는 6자 이상으로 정하세요.' });
    if (isDesktop && backupPassword !== backupPassword2) return setMessage({ kind: 'error', text: '암호 확인이 맞지 않습니다. 같은 암호를 두 번 입력하세요.' });
    setBusy(true);
    try {
      const all = await isCompleteYearBackup(backupYear); // 다른 연도의 헌금·이력이 없을 때만 전체 백업으로 취급
      const name = await saveBackupFile('backup', [backupYear], (done, total) => setBackupProgress({ done, total }), isDesktop ? backupPassword : undefined);
      // 일부 연도만 저장한 백업은 마지막 백업 기록으로 치지 않습니다(저장하지 않은 연도에 변경이 남아 있을 수 있음).
      if (all) await markBackupDone();
      // 기록 저장이 실패해도 파일은 저장됐으므로 '백업 실패'로 안내하지 않습니다.
      await update((cur) => ({ manualBackupAt: { ...cur.manualBackupAt, [backupYear]: new Date().toISOString() } })).catch((e) => console.error('백업 시각 기록 실패', e));
      closeBackup();
      setMessage({ kind: 'info', text: `${name} 백업 파일을 저장했습니다. (${backupYear}년)` });
    } catch (err) {
      setMessage({ kind: 'error', text: `백업 실패: ${(err as Error).message}` });
    } finally {
      setBusy(false);
      setBackupProgress(null);
    }
  }, [markBackupDone, update, settings.manualBackupAt, years, backupYear, backupBlocked, isDesktop, backupPassword, backupPassword2]);
  const closeBackup = () => {
    setBackupOpen(false);
    setBackupPassword('');
    setBackupPassword2('');
  };

  // 백업 파일 복원(useRestore.ts)
  const restoreApi = useRestore({ backupBlocked, setBusy, setMessage });

  return {
    ...appUpdateApi,
    isDesktop,
    autoBackupEnabled: settings.autoBackupEnabled,
    toggleAutoBackup,
    theme: settings.theme,
    changeTheme: (v: AppTheme) => void update({ theme: v }),
    themeOptions: THEME_OPTIONS,
    printTheme: settings.printTheme,
    changePrintTheme: (v: PrintTheme) => void update({ printTheme: v }),
    printThemeOptions: PRINT_THEME_OPTIONS,
    fontScale: settings.fontScale,
    changeFontScale: (v: FontScale) => void update({ fontScale: v }),
    fontScaleOptions: [
      { value: 'SMALL' as const, label: '작게' },
      { value: 'NORMAL' as const, label: '보통' },
      { value: 'LARGE' as const, label: '크게' },
      { value: 'XLARGE' as const, label: '매우 크게' },
    ],
    periodicBusyOpen,
    closePeriodicBusy: () => setPeriodicBusyOpen(false),
    lastBackupLabel: settings.lastBackupAt ? formatDateTime(settings.lastBackupAt) : '없음',
    hasFullBackup: !!settings.lastBackupAt,
    lastCloseBackupLabel: settings.lastCloseBackupAt ? formatDateTime(settings.lastCloseBackupAt) : '없음',
    // 최근 연도부터: { year: '2026', at: '2026-11-21 10:00' }
    manualBackups: Object.entries(settings.manualBackupAt)
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([year, at]) => ({ year, at: formatDateTime(at) })),
    hasMembersOrDonations,
    backupNow,
    backupOpen,
    openBackup: () => !backupBlocked && setBackupOpen(true),
    cancelBackup: closeBackup,
    backupPassword,
    setBackupPassword,
    backupPassword2,
    setBackupPassword2,
    ...restoreApi,
    // 연도별 백업 선택
    backupYearOptions: years,
    backupYear,
    setBackupYear: setBackupYearPick,
    ...danger,
    backupBlocked,
    demoBrowser: !desktop(),
    hasData,
    busy,
    backupProgress,
    message,
  };
}
