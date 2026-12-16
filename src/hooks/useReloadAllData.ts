import { useCallback } from 'react';
import { reportReadFailure } from '../services/errorMessage';
import { useDonationActions } from '../contexts/DonationContext';
import { useMemberActions } from '../contexts/MemberContext';
import { useOfferingActions } from '../contexts/OfferingTypeContext';

/**
 * 복원·초기화·시연 데이터처럼 저장소를 통째로 바꾼 뒤, 성도·헌금 종류·헌금 내역을 모두 다시 읽는 함수를 돌려줍니다.
 * 바꾸는 일은 이미 끝났으므로 다시 읽기에 실패해도 오류를 던지지 않고 따로 알립니다('복원 실패'로 잘못 안내하지 않게).
 */
export function useReloadAllData(): () => Promise<unknown> {
  const members = useMemberActions();
  const offerings = useOfferingActions();
  const donations = useDonationActions();
  return useCallback(() => Promise.all([members.reload(), offerings.reload(), donations.reloadAll()]).catch(reportReadFailure('바뀐 내용을')), [members, offerings, donations]);
}
