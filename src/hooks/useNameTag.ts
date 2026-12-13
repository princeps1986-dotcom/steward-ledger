import { useCallback, useMemo } from 'react';
import { useMemberById, useMembers } from '../contexts/MemberContext';
import { duplicateNames, memberTag, nameDisambiguator } from '../services/domain/memberName';

/**
 * 보고서에서 성도명 옆에 작게 붙일 구분 표기를 돌려주는 함수.
 * 동명이인이면 연락처 뒷4자리(없으면 직분), 아니면 null. 무명/방문자(memberId null)는 항상 null입니다.
 */
export function useNameTag(withPosition = false): (memberId: string | null | undefined) => string | null {
  const members = useMembers();
  const memberById = useMemberById();
  const dup = useMemo(() => duplicateNames(members), [members]);
  const tag = withPosition ? memberTag : nameDisambiguator;
  return useCallback((memberId) => (memberId ? tag(memberById.get(memberId), dup) : null), [memberById, dup, tag]);
}
