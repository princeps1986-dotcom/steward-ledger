import { allowed } from '../../../services/auth/access';
import type { useSettingsPage } from '../../../hooks/useSettingsPage';

declare const __APP_VERSION__: string; // vite.config.ts의 define(package.json version)

type Props ={ s: ReturnType<typeof useSettingsPage> };

/** 프로그램 업데이트 영역(데스크톱 앱, 관리자·재정담당). 상태와 동작은 useAppUpdate.ts */
export function AppUpdateSection({ s }: Props) {
  return (
    <>
      {/* 데스크톱 앱에서만: 단추를 누를 때만 인터넷에 접속해 바뀐 부분을 받고, 앱을 닫을 때 설치합니다. */}
      {s.isDesktop && allowed('update:check') ? (
        <section className="card space-y-3" aria-labelledby="app-update-title">
          <h3 id="app-update-title" className="font-semibold">
            프로그램 업데이트 <span className="ml-1 text-sm font-normal text-gray-500">현재 버전 {__APP_VERSION__}</span>
          </h3>
          <p className="text-sm text-gray-600">[업데이트 확인]을 누를 때만 인터넷에 접속합니다. 새 버전은 바뀐 부분만 내려받고, 앱을 닫을 때 설치된 뒤 앱이 자동으로 다시 열리며 데이터는 그대로 유지됩니다.</p>
          <div className="flex flex-wrap items-center gap-2">
            {s.appUpdate.state === 'available' ? (
              <button className="btn-primary" onClick={() => void s.downloadUpdate()}>
                {s.appUpdate.latest} 내려받기
              </button>
            ) : (
              <button className="btn" onClick={() => void s.checkUpdate()} disabled={s.appUpdate.state === 'checking' || s.appUpdate.state === 'downloading' || s.appUpdate.state === 'ready'}>
                {s.appUpdate.state === 'checking' ? '확인하는 중…' : '업데이트 확인'}
              </button>
            )}
            {/* 상태가 바뀔 때만 읽어 줍니다. 내려받기 %는 알림 영역 밖에 두어 숫자가 바뀔 때마다 읽지 않게 합니다. */}
            <span className="text-sm" aria-live="polite">
              {s.appUpdate.state === 'latest' && `최신 버전입니다 (${s.appUpdate.current}).`}
              {s.appUpdate.state === 'available' && `새 버전 ${s.appUpdate.latest}이 있습니다 (현재 ${s.appUpdate.current}).`}
              {s.appUpdate.state === 'downloading' && `${s.appUpdate.latest} 내려받는 중…`}
              {s.appUpdate.state === 'ready' && <b className="text-emerald-700">{s.appUpdate.latest} 준비 완료. 앱을 닫으면 백업 후 설치하고 자동으로 다시 엽니다.</b>}
              {s.appUpdate.state === 'error' && <span className="text-red-700">{s.appUpdate.text}</span>}
            </span>
            {s.appUpdate.state === 'downloading' ? <span className="text-sm tabular-nums">{s.appUpdate.percent}%</span> : null}
          </div>
        </section>
      ) : null}
    </>
  );
}
