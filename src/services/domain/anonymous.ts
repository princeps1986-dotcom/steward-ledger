import type { Donation } from '../../contexts/types';

const ANONYMOUS_PREFIX = '무명#';
// 예전 표기(`무명1`)도 같은 번호로 봅니다. 이미 저장된 내역은 이름을 바꾸지 않고 번호만 이어 매깁니다.
const ANON_RE = /^무명#?(\d+)$/;

/** 그날의 무명 내역(성도 없음)이면 번호, 아니면 null */
const anonNo = (d: Donation, date: string): number | null => {
  if (d.date !== date || d.memberId !== null) return null;
  const m = ANON_RE.exec(d.donorDisplayName);
  return m ? Number(m[1]) : null;
};

/**
 * 무명/방문자 자동 표기명. 해당 날짜에 저장된 `무명#N`(예전 `무명N` 포함) 중 가장 큰 번호 + 1 (없으면 `무명#1`).
 * 별도 카운터를 저장하지 않으므로 삭제·저장 취소·날짜 변경 시에도 저장 내역과 항상 일치합니다.
 */
export function nextAnonymousName(donations: readonly Donation[], date: string): string {
  let max = 0;
  for (const d of donations) max = Math.max(max, anonNo(d, date) ?? 0);
  return `${ANONYMOUS_PREFIX}${max + 1}`;
}

/**
 * 저장 직전 확인: 자동 번호(`무명#N`)가 그날 이미 있는 무명 내역의 번호와 겹치면 다음 번호를, 아니면 그대로 돌려줍니다.
 * 화면의 자동 번호는 메모리에 올라온 달로만 정하므로, 그 달을 읽는 중이거나 읽기에 실패했을 때 번호가 겹치는 것을 막습니다.
 */
export function uniqueAnonymousName(dayRows: readonly Donation[], date: string, name: string): string {
  const m = ANON_RE.exec(name);
  if (!m) return name;
  const taken = dayRows.some((d) => anonNo(d, date) === Number(m[1]));
  return taken ? nextAnonymousName(dayRows, date) : name;
}
