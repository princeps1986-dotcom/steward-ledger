import { useSettingsPage } from '../../../hooks/useSettingsPage';
import { allowed } from '../../../services/auth/access';
import { demoClearButton } from '../../../services/demo/demoState';
import { Modal } from '../../shared/Modal';
import { Notice } from '../../shared/Notice';
import { ThemePicker } from '../../shared/ThemePicker';
import { ConfirmFooter } from '../../shared/ConfirmFooter';
import { AppUpdateSection } from './AppUpdateSection';
import { CloudSection } from './CloudSection';
import { DemoResetSection } from './DemoResetSection';
import { YearLockSection } from './YearLockSection';
import { RestoreControls } from './RestoreControls';

export function SettingsPage() {
  const s = useSettingsPage();
  // 열람자는 설정 전체가 아니라 화면 테마만 바꿀 수 있습니다(역할 표의 settings:full).
  if (!allowed('settings:full')) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <section className="card space-y-3">
          <h3 className="font-semibold">
            화면 <span className="ml-1 text-xs font-normal text-gray-500">바꾸면 바로 적용됩니다</span>
          </h3>
          <ThemePicker legend="화면 테마" value={s.theme} options={s.themeOptions} onChange={s.changeTheme} />
          <ThemePicker legend="인쇄 양식 색상 (보고서 인쇄)" value={s.printTheme} options={s.printThemeOptions} onChange={s.changePrintTheme} />
        </section>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Notice message={s.message} />

      {/* 프로그램 업데이트는 맨 위에(새 버전 확인을 찾기 쉽게) */}
      <AppUpdateSection s={s} />

      <section className="card space-y-3">
        <h3 className="font-semibold">
          화면 · 입력 <span className="ml-1 text-xs font-normal text-gray-500">바꾸면 바로 적용됩니다</span>
        </h3>
        <ThemePicker legend="화면 테마" value={s.theme} options={s.themeOptions} onChange={s.changeTheme} />
        <ThemePicker legend="인쇄 양식 색상 (보고서 인쇄)" value={s.printTheme} options={s.printThemeOptions} onChange={s.changePrintTheme} />
        <label className="block w-48">
          <span className="label">화면 글자 크기</span>
          <select className="input" value={s.fontScale} onChange={(e) => s.changeFontScale(e.target.value as typeof s.fontScale)}>
            {s.fontScaleOptions.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      </section>

      <section className="card space-y-3">
        <h3 className="font-semibold">
          자동 백업
        </h3>
        {/* 자동 백업은 데스크톱 앱에서만 동작하므로 브라우저에서는 꺼진 상태로 보여 주고 바꿀 수 없습니다. */}
        <label className={`flex flex-wrap items-center gap-3 rounded-lg border-2 p-3 ${s.isDesktop && s.autoBackupEnabled ? 'border-emerald-500 bg-emerald-50' : 'border-red-400 bg-red-50'}`}>
          <input type="checkbox" className="h-5 w-5 cursor-pointer" checked={s.isDesktop && s.autoBackupEnabled} disabled={!s.isDesktop || s.backupBlocked} onChange={(e) => s.toggleAutoBackup(e.target.checked)} />
          <span className="text-base font-semibold text-gray-900">변경 사항이 있으면 해당 연도 자동 백업: 10분마다 (최근 3개 보관)</span>
        </label>
        <p className="rounded border border-amber-200 bg-amber-50 p-2 text-sm font-semibold text-amber-900">
          자동 백업 파일은 이 PC의 키로 잠겨 있어, PC를 바꾸거나 Windows를 다시 설치하면 자동 백업 파일로 복원할 수 없습니다. 아래 [백업 파일 저장]으로 수동 백업을 하고, 메일·USB 같은 별도 저장소에 보관하세요.
        </p>
        {s.isDesktop && !s.autoBackupEnabled ? <p className="text-sm font-semibold text-red-700">10분 자동 백업이 꺼져 있습니다. 앱이 비정상 종료되면 마지막 백업 이후 입력한 내용을 잃을 수 있습니다.</p> : null}
        <p className="text-sm text-gray-600">앱을 닫을 때는 체크와 상관없이, 마지막 전체 백업 이후 바뀐 내용이 있으면 항상 전체 백업합니다(최근 10개와, 지난 6개월은 달마다 1개 보관).</p>
        {!s.isDesktop ? <p className="text-sm text-gray-600">자동 백업은 PC(데스크톱 앱)에서만 작동합니다. 브라우저에서는 [백업 파일 저장]으로 직접 백업하세요.</p> : null}
        {s.backupBlocked ? <p className="text-sm font-semibold text-red-700">시연 데이터를 쓰는 동안에는 백업·복원과 자동 백업을 쓸 수 없습니다. {demoClearButton()} 후 다시 쓸 수 있습니다.</p> : null}
      </section>

      <section className="card space-y-3">
        <h3 className="flex items-center gap-2 font-semibold">
          백업 · 복원
        </h3>
        <div className="flex gap-2">
          {/* 백업은 연도를 선택해서 하므로 헌금 내역이 있는 연도가 없으면 누를 수 없습니다. */}
          <button
            className="btn-primary"
            onClick={s.openBackup}
            disabled={s.busy || s.backupBlocked || s.backupYearOptions.length === 0}
            title={s.backupYearOptions.length === 0 ? '헌금 내역이 있어야 백업할 수 있습니다.' : undefined}
          >
            백업 파일 저장
          </button>
          {/* 복원은 관리자만(복원으로 일괄 삭제 제한·연도 잠금이 우회되지 않게) */}
          {allowed('backup:restore') ? <RestoreControls s={s} /> : null}
        </div>
        {/* 전체 백업(앱 종료 때 자동 백업, 모든 연도를 담은 직접 백업)이 성공했을 때만 갱신됩니다. */}
        <p className="text-sm text-gray-600">마지막 전체 백업 시각: {s.lastBackupLabel}</p>
        {/* 종료 백업은 데스크톱 앱에만 있습니다. 정상적으로 성공한 것만 기록됩니다. */}
        {s.isDesktop ? <p className="text-sm text-gray-600">마지막 종료 자동 백업 시각: {s.lastCloseBackupLabel}</p> : null}
        <div className="text-sm text-gray-600">
          <p>연도별 수동 백업{s.manualBackups.length ? '' : ': 없음'}</p>
          {s.manualBackups.length ? (
            <table className="mt-1 w-auto border-collapse">
              <thead>
                <tr className="border-b border-gray-200 text-xs text-gray-500">
                  <th className="py-1 pr-6 text-left font-normal">백업한 연도</th>
                  <th className="py-1 text-left font-normal">백업 시각</th>
                </tr>
              </thead>
              <tbody>
                {s.manualBackups.map((b) => (
                  <tr key={b.year} className="border-b border-gray-100 last:border-0">
                    <td className="py-1 pr-6 font-semibold text-gray-800">{b.year}년</td>
                    <td className="py-1 tabular-nums">{b.at}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </div>
      </section>

      <Modal
        open={s.backupOpen}
        onClose={s.cancelBackup}
        title="백업 파일을 저장할까요?"
        description="백업할 연도를 선택하고 확인하세요."
        footer={
          <ConfirmFooter
            onCancel={s.cancelBackup}
            onConfirm={s.backupNow}
            busy={s.busy}
            confirmDisabled={!s.backupYear}
            confirmLabel={s.busy ? `저장하는 중…${s.backupProgress ? ` (${s.backupProgress.done}/${s.backupProgress.total}달)` : ''}` : `${s.backupYear}년 백업 파일 저장`}
          />
        }
      >
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label className="text-gray-600" htmlFor="backup-year">
            백업할 연도
          </label>
          <select id="backup-year" className="input w-28" value={s.backupYear} onChange={(e) => s.setBackupYear(e.target.value)} disabled={s.backupYearOptions.length === 0 || s.busy}>
            {s.backupYearOptions.length === 0 ? <option value="">연도 없음</option> : null}
            {s.backupYearOptions.map((y) => (
              <option key={y} value={y}>
                {y}년
              </option>
            ))}
          </select>
        </div>
        <p className="mt-3 text-sm text-gray-600">
          {s.backupYearOptions.length === 0 ? (
            '헌금 내역이 있는 연도만 백업할 수 있습니다.'
          ) : (
            <>
              <b className="text-red-700 underline">선택한 연도</b>의 헌금과 성도·헌금 종류가 함께 저장됩니다.<br/>다른 연도의 내역은 이 백업 파일에 들어가지 않습니다.
            </>
          )}
        </p>
        {/* 데스크톱 앱의 직접 백업은 사용자가 정한 암호로 잠급니다(다른 PC에서도 이 암호로 복원). 앱은 암호를 저장하지 않습니다. */}
        {s.isDesktop ? (
          <div className="mt-3 space-y-2 rounded border border-gray-200 p-2 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <label className="w-20 text-gray-600" htmlFor="backup-pw">
                백업 암호
              </label>
              <input id="backup-pw" type="password" className="input w-56" autoComplete="new-password" value={s.backupPassword} onChange={(e) => s.setBackupPassword(e.target.value)} disabled={s.busy} placeholder="10자 이상" />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="w-20 text-gray-600" htmlFor="backup-pw2">
                암호 확인
              </label>
              <input id="backup-pw2" type="password" className="input w-56" autoComplete="new-password" value={s.backupPassword2} onChange={(e) => s.setBackupPassword2(e.target.value)} disabled={s.busy} />
            </div>
            {/* 암호 확인·저장 실패 같은 안내는 창 뒤의 화면 위쪽에도 뜨지만 창에 가려지므로 여기에도 보여 줍니다. */}
            {s.message?.kind === 'error' ? <p className="rounded bg-red-50 p-2 text-red-700">{s.message.text}</p> : null}
            <p className="font-semibold text-red-700">암호를 잊으면 이 백업 파일은 어떤 방법으로도 복원할 수 없습니다. 암호를 따로 적어 안전하게 보관하세요.</p>
          </div>
        ) : null}
      </Modal>

      {/* 연도 잠금은 계정이 있는 PC앱에서만(브라우저 시연 모드에는 없음). 기간 헌금 삭제는 [관리] 탭에 있습니다. */}
      <CloudSection />
      {s.isDesktop ? <YearLockSection /> : null}

      <DemoResetSection s={s} />

      <Modal
        open={s.periodicBusyOpen}
        onClose={s.closePeriodicBusy}
        title="자동 백업 중입니다"
        footer={
          <button className="btn-primary" onClick={s.closePeriodicBusy} autoFocus>
            확인
          </button>
        }
      >
        <p className="text-sm">지금 자동 백업을 저장하는 중이라 끌 수 없습니다. 오른쪽 아래에 '자동 백업 완료'가 뜬 뒤 다시 해제하세요.</p>
      </Modal>

    </div>
  );
}
