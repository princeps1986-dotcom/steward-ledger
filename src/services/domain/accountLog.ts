import type { AccountLogEntry, AccountLogKind } from '../desktopBridge';

export const ACCOUNT_LOG_KINDS: { key: AccountLogKind; label: string }[] = [
  { key: 'login', label: '로그인' },
  { key: 'signup', label: '가입' },
  { key: 'password', label: '비밀번호' },
  { key: 'role', label: '권한' },
  { key: 'other', label: '기타' },
];
export const KIND_LABEL = Object.fromEntries(ACCOUNT_LOG_KINDS.map((k) => [k.key, k.label])) as Record<AccountLogKind, string>;

/** 기록의 구분. 새 기록은 main이 적어 두고, 구분이 없는 예전(구글 로그인 때) 기록은 내용 글자로 나눕니다. */
export function kindOf(e: AccountLogEntry): AccountLogKind {
  if (e.kind) return e.kind;
  if (e.text.includes('PIN')) return 'password';
  if (e.text.includes('로그인')) return 'login';
  if (/등록|역할|사용 중지|사용 재개/.test(e.text)) return 'role';
  return 'other';
}

/** 구분('all'이면 전체)과 검색어(일시·사람·내용, 대소문자 무시)로 거릅니다. 일시는 화면에 보이는 모양(formatted)으로 찾습니다. */
export function filterAccountLog<T extends AccountLogEntry>(log: T[], kind: AccountLogKind | 'all', query: string, formatted: (at: string) => string): T[] {
  const q = query.trim().toLowerCase();
  return log.filter((e) => (kind === 'all' || kindOf(e) === kind) && (!q || `${formatted(e.at)} ${e.who} ${e.text}`.toLowerCase().includes(q)));
}
