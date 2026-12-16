import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from 'react';
import { useSettings, useSettingsActions } from '../contexts/SettingsContext';
import type { ChurchInfo } from '../contexts/types';
import { EMPTY_CHURCH_INFO } from '../services/domain/receipt';
import { readSealImage } from '../services/domain/sealImage';
import { useExclusive } from './exclusive';
import { useUnsavedChanges } from './unsavedChanges';

type Message = { kind: 'error' | 'info'; text: string } | null;
export type SealKey = 'sealImage' | 'pastorSealImage';

/** 헌금 종류 화면의 기부금영수증 교회 정보: 입력값을 쥐고 있다가 [저장]을 눌러야 설정에 반영합니다. */
export function useChurchInfoForm() {
  const saved = useSettings().churchInfo;
  const { update } = useSettingsActions();
  const [draft, setDraft] = useState<ChurchInfo>(saved ?? EMPTY_CHURCH_INFO);
  const [message, setMessage] = useState<Message>(null);
  // 다른 설정이 저장돼도 saved는 내용이 같은 새 객체로 바뀌므로, 내용이 바뀌었을 때만 칸을 다시 채웁니다(입력하던 내용이 지워지지 않게).
  const savedText = useMemo(() => JSON.stringify(saved ?? EMPTY_CHURCH_INFO), [saved]);
  useEffect(() => {
    setDraft(JSON.parse(savedText) as ChurchInfo);
  }, [savedText]);

  const set = useCallback((k: keyof ChurchInfo, v: string | undefined) => setDraft((d) => ({ ...d, [k]: v })), []);
  const pickSeal = useCallback(
    async (k: SealKey, e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = ''; // 같은 파일을 다시 골라도 onChange가 오도록
      if (!file) return;
      try {
        set(k, await readSealImage(file));
        setMessage(null);
      } catch (err) {
        setMessage({ kind: 'error', text: (err as Error).message });
      }
    },
    [set],
  );
  const once = useExclusive(); // 저장 중에 다시 눌러도 한 번만 저장
  const save = useCallback(() => once(async () => {
    const trimmed: ChurchInfo = { ...draft, name: draft.name.trim(), address: draft.address.trim(), registrationNo: draft.registrationNo.trim(), legalBasis: draft.legalBasis.trim(), pastorName: draft.pastorName.trim() };
    try {
      await update({ churchInfo: trimmed });
      setMessage({ kind: 'info', text: '교회 정보를 저장했습니다.' });
    } catch (e) {
      console.error('교회 정보 저장 실패', e); // 원문은 콘솔에, 화면에는 한글 문장만
      setMessage({ kind: 'error', text: '저장하지 못했습니다. 잠시 뒤 다시 시도하세요.' });
    }
  }), [once, draft, update]);
  const cancel = useCallback(() => {
    setDraft(saved ?? EMPTY_CHURCH_INFO);
    setMessage(null);
  }, [saved]);

  const base = saved ?? EMPTY_CHURCH_INFO;
  const dirty = (Object.keys({ ...base, ...draft }) as (keyof ChurchInfo)[]).some((k) => (draft[k] ?? '').trim() !== (base[k] ?? '').trim());
  useUnsavedChanges(dirty);
  return { draft, set, pickSeal, save, cancel, dirty, message };
}
