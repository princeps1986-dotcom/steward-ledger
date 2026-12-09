import { useCallback } from 'react';
import { useDonationActions } from '../contexts/DonationContext';
import { useMemberActions } from '../contexts/MemberContext';
import { useOfferingActions } from '../contexts/OfferingTypeContext';

/** 복원·초기화·시연 데이터처럼 저장소를 통째로 바꾼 뒤, 성도·헌금 종류·헌금 내역을 모두 다시 읽는 함수를 돌려줍니다. */
export function useReloadAllData(): () => Promise<unknown> {
  const members = useMemberActions();
  const offerings = useOfferingActions();
  const donations = useDonationActions();
  return useCallback(() => Promise.all([members.reload(), offerings.reload(), donations.reloadAll()]), [members, offerings, donations]);
}
