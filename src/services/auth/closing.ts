// 앱을 닫는 중(종료 전 백업)인지 알리는 작은 저장소. 화면이 잠겨 있으면 종료 안내 덮개가 잠금 화면 아래로 가려지므로,
// 잠금 화면이 이 값을 읽어 [백업 없이 종료]를 직접 보여 줍니다(App의 useAutoBackupBridge가 켜고 끕니다).
import { useSyncExternalStore } from 'react';

let closing = false;
const subs = new Set<() => void>();

export function setClosingNotice(v: boolean): void {
  if (closing === v) return;
  closing = v;
  subs.forEach((f) => f());
}

export const useClosingNotice = (): boolean =>
  useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => closing,
  );

// 로그아웃하면 열쇠가 사라져 저장소를 읽을 수 없고, 로그아웃 뒤 창을 닫으면 종료 백업도 건너뜁니다.
// 그래서 로그아웃 직전에 App이 등록한 일(종료 백업)을 먼저 합니다. 반환: 실패 안내(없으면 null).
let beforeSignOut: (() => Promise<string | null>) | null = null;

/** App이 로그아웃 직전에 할 일을 등록합니다. 반환 함수로 해제합니다. */
export function onBeforeSignOut(fn: () => Promise<string | null>): () => void {
  beforeSignOut = fn;
  return () => {
    if (beforeSignOut === fn) beforeSignOut = null;
  };
}

/** 등록된 일을 합니다(앱이 열려 있지 않으면 할 일 없음). 실패 안내를 돌려줍니다. */
export const runBeforeSignOut = (): Promise<string | null> => beforeSignOut?.() ?? Promise.resolve(null);
