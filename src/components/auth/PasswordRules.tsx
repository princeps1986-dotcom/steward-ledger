import { checkPassword } from '../../services/auth/password';

/** 입력하는 대로 맞춘 규칙을 보여 주는 체크리스트. again을 주면(확인 칸 아래) "두 칸이 같음"만 봅니다. */
export function PasswordRules({ pw, again }: { pw: string; again?: string }) {
  const c = checkPassword(pw);
  const items: [string, boolean][] =
    again !== undefined
      ? [['두 칸이 같음', pw.length > 0 && pw === again]]
      : [
          ['8자 이상', c.length],
          ['영문자', c.letter],
          ['숫자', c.digit],
          ['특수문자 (!@#$ 등)', c.special],
          ...(c.plain ? [] : ([['한글·빈칸은 쓸 수 없음', false]] as [string, boolean][])),
        ];
  return (
    <ul aria-label="비밀번호 규칙" className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm">
      {items.map(([text, ok]) => (
        <li key={text} className={ok ? 'font-medium text-emerald-700' : 'text-gray-500'}>
          <span aria-hidden="true" className="mr-1.5 inline-block w-4 text-center">
            {ok ? '✓' : '○'}
          </span>
          {text}
          <span className="sr-only">{ok ? ' 맞음' : ' 아직'}</span>
        </li>
      ))}
    </ul>
  );
}
