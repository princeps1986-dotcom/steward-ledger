// @vitest-environment node
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { formatRecoveryCode, passwordOk } from './password';

const { passwordProblem } = createRequire(import.meta.url)('../../../electron/userStore.cjs') as { passwordProblem(pw: string): string | null };

describe('비밀번호 규칙(화면)', () => {
  it('main(userStore.cjs)의 규칙과 같게 판단한다', () => {
    for (const pw of ['Passw0rd!', 'Pa0!', 'Password1', 'password!', '12345678!', 'Pass word1!', '비밀Pass1!', 'aB3$aB3$', 'x'.repeat(62) + '1!', 'x'.repeat(63) + '1!', ''])
      expect([pw, passwordOk(pw)]).toEqual([pw, passwordProblem(pw) === null]);
  });

  it('복구 코드는 대문자로 바꾸고 4자마다 하이픈을 넣는다(16자까지)', () => {
    expect(formatRecoveryCode('k7qm 4rtx-9hwpc2ndXX')).toBe('K7QM-4RTX-9HWP-C2ND');
    expect(formatRecoveryCode('ab')).toBe('AB');
  });
});
