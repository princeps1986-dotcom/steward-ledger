import { useMemo, useRef } from 'react';

/**
 * 비동기 작업이 끝나기 전에 다시 호출되면 두 번째 호출을 무시하는 가드(연타·Enter 반복 방지).
 * React 상태는 다음 렌더 뒤에야 바뀌므로, 바로 막으려면 이런 즉시 값(ref 등)이 필요합니다.
 */
export function createExclusive(flag: { current: boolean }) {
  return async (fn: () => Promise<void>): Promise<void> => {
    if (flag.current) return;
    flag.current = true;
    try {
      await fn();
    } finally {
      flag.current = false;
    }
  };
}

/** 컴포넌트·훅용 createExclusive: 단추(작업)마다 하나씩 두면 그 작업만 끝날 때까지 다시 누른 것을 무시합니다. */
export function useExclusive() {
  const flag = useRef(false);
  return useMemo(() => createExclusive(flag), []);
}
