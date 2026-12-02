import { useEffect } from 'react';
import { CHANGELOG } from '../../changelog';
import type { AppSettings } from '../../contexts/types';
import { useSettings, useSettingsActions, useSettingsSelector } from '../../contexts/SettingsContext';
import { desktop } from '../../services/desktopBridge';
import { Modal } from './Modal';

declare const __APP_VERSION__: string; // vite.config.ts의 define(package.json version)

const MAJOR = '★';
const parts = (v: string) => v.split('.').map(Number);
/** 버전 비교(1.10.0 > 1.9.0처럼 숫자로). a가 크면 양수 */
function compareVersions(a: string, b: string): number {
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/**
 * 마지막으로 본 버전 다음부터 지금 버전까지의 항목을 최신순으로 모읍니다(건너뛴 버전의 안내도 보이게).
 * 본 버전 기록이 없으면 지금 버전 항목만. ★로 시작하는 항목은 major로 나눕니다(★는 지움).
 */
export function notesSince(changelog: Record<string, string[]>, seenVersion: string | undefined, version: string): { major: string[]; others: string[] } {
  const versions = seenVersion ? Object.keys(changelog).filter((v) => compareVersions(v, seenVersion) > 0 && compareVersions(v, version) <= 0).sort((a, b) => compareVersions(b, a)) : [version];
  const all = versions.flatMap((v) => changelog[v] ?? []);
  return { major: all.filter((n) => n.startsWith(MAJOR)).map((n) => n.slice(MAJOR.length).trim()), others: all.filter((n) => !n.startsWith(MAJOR)) };
}

/**
 * 업데이트 후 첫 실행인지 판단합니다. 'show' = 변경 내역 창, 'record' = 창 없이 이 버전을 본 것으로 기록, 'none' = 할 일 없음.
 * 새로 설치한 앱(이전 버전을 본 적도, 백업한 적도 없음)에는 띄우지 않습니다.
 */
export function whatsNewAction(s: AppSettings, version: string, notes: string[] | undefined): 'show' | 'record' | 'none' {
  if (s.seenVersion === version) return 'none';
  const existingUser = !!(s.seenVersion || s.lastBackupAt || s.lastCloseBackupAt);
  return notes?.length && existingUser ? 'show' : 'record';
}

export function WhatsNewModal() {
  const settings = useSettings();
  const loaded = useSettingsSelector((s) => s.loaded);
  const { update } = useSettingsActions();
  const { major, others } = notesSince(CHANGELOG, settings.seenVersion, __APP_VERSION__);
  const action = loaded && desktop() ? whatsNewAction(settings, __APP_VERSION__, [...major, ...others]) : 'none';

  useEffect(() => {
    if (action === 'record') void update({ seenVersion: __APP_VERSION__ });
  }, [action, update]);

  const close = () => void update({ seenVersion: __APP_VERSION__ });
  return (
    <Modal
      open={action === 'show'}
      onClose={close}
      title={`새 버전 ${__APP_VERSION__}에서 바뀐 점`}
      footer={
        <button className="btn-primary" onClick={close} autoFocus>
          확인
        </button>
      }
    >
      <WhatsNewList major={major} others={others} />
    </Modal>
  );
}

/** 주요 변경은 맨 위 강조 상자에 굵게, 나머지는 그 아래 점 목록으로 보여 줍니다. */
export function WhatsNewList({ major, others }: { major: string[]; others: string[] }) {
  const list = (items: string[], bold = false) => (
    <ul className={`list-disc space-y-1 pl-5 text-sm ${bold ? 'font-semibold' : ''}`}>
      {items.map((n) => (
        <li key={n}>{n}</li>
      ))}
    </ul>
  );
  if (!major.length) return list(others);
  return (
    <div className="space-y-3">
      <section aria-labelledby="whats-new-major" className="rounded border border-blue-200 bg-blue-50 px-3 py-2 text-blue-700">
        <h4 id="whats-new-major" className="mb-1 text-sm font-bold">
          주요 변경
        </h4>
        {list(major, true)}
      </section>
      {others.length ? (
        <section aria-labelledby="whats-new-others">
          <h4 id="whats-new-others" className="mb-1 text-sm font-semibold text-gray-600">
            그 밖의 변경
          </h4>
          {list(others)}
        </section>
      ) : null}
    </div>
  );
}
