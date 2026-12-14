import { useEffect, useId } from 'react';

const dirty = new Set<string>();

/** 화면에 저장하지 않은 입력이 있는 동안 표시해 둡니다. 메뉴를 옮기기 전에 이 표시가 있으면 떠날지 묻습니다(useAppNav). */
export function useUnsavedChanges(isDirty: boolean): void {
  const id = useId();
  useEffect(() => {
    if (!isDirty) return;
    dirty.add(id);
    return () => void dirty.delete(id);
  }, [id, isDirty]);
}

export const hasUnsavedChanges = (): boolean => dirty.size > 0;
