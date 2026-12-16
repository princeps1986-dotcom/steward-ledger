import { useEffect, useState } from 'react';
import { subscribeCommits } from '../services/storage/tabSyncChannel';

/**
 * 저장된 값 하나를 화면에서 씁니다: 처음에 읽고, 그 키가 저장될 때마다 다시 읽습니다. 아직 못 읽었으면 undefined, 읽기에 실패하면 error가 true.
 * 화면이 값을 한 번 읽어 베껴 두면 나중에 실제 상태와 어긋나므로 이것을 씁니다. read는 컴포넌트 밖의 함수여야 합니다(바뀌면 다시 구독).
 */
export function useStored<T>(key: string, read: () => Promise<T>): { value: T | undefined; error: boolean } {
  const [state, setState] = useState<{ value: T | undefined; error: boolean }>({ value: undefined, error: false });
  useEffect(() => {
    let latest = 0; // 늦게 끝난 예전 읽기가 새 값을 덮지 않게
    const load = () => {
      const mine = ++latest;
      void read().then(
        (value) => mine === latest && setState({ value, error: false }),
        () => mine === latest && setState((s) => ({ ...s, error: true })),
      );
    };
    const off = subscribeCommits((keys) => keys.includes(key) && load());
    load();
    return () => {
      latest = -1;
      off();
    };
  }, [key, read]);
  return state;
}
