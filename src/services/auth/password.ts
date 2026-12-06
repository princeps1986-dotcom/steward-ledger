/**
 * 비밀번호 규칙(main의 electron/userStore.cjs passwordProblem과 같은 규칙): 8~64자, 영문자·숫자·특수문자 각각 하나 이상, 한글·빈칸 없음.
 * 화면은 체크리스트로 보여 주고, 다 맞아야 단추를 켭니다. 최종 확인은 main이 한 번 더 합니다.
 */
export interface PasswordCheck {
  length: boolean;
  letter: boolean;
  digit: boolean;
  special: boolean;
  /** 영문자·숫자·특수문자 말고 다른 글자(한글·빈칸)가 없음 */
  plain: boolean;
}

export function checkPassword(pw: string): PasswordCheck {
  return {
    length: pw.length >= 8 && pw.length <= 64,
    letter: /[A-Za-z]/.test(pw),
    digit: /\d/.test(pw),
    special: /[!-/:-@[-`{-~]/.test(pw), // 키보드의 특수문자(!@#$ 등)
    plain: /^[\x21-\x7e]*$/.test(pw),
  };
}

export const passwordOk = (pw: string) => Object.values(checkPassword(pw)).every(Boolean);

/** 복구 코드 입력 정리: 대문자로 바꾸고 4자마다 하이픈(K7QM-4RTX-…) */
export function formatRecoveryCode(text: string): string {
  const raw = text.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
  return raw.match(/.{1,4}/g)?.join('-') ?? '';
}
