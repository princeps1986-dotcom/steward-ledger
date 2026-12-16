type AmountParse =
  | { kind: 'empty' }
  | { kind: 'ok'; value: number }
  | { kind: 'invalid'; reason: string };

const MAX_DIGITS = 15; // Number.MAX_SAFE_INTEGER 이하 보장
/** 헌금 한 건의 최대 금액(1조 원). 화면 입력과 파일 불러오기가 같은 기준을 씁니다. */
export const MAX_AMOUNT = 1_000_000_000_000;
/** 금액 단위: 10원 단위만 받습니다(1원 단위는 안 됨). */
export const AMOUNT_UNIT = 10;
// 천 단위 쉼표 표기. toLocaleString('ko-KR')과 같은 결과이며, 한 번만 만들어 재사용합니다(1,000번에 약 10ms → 0.4ms, 브라우저 측정).
const KO_NUMBER = new Intl.NumberFormat('ko-KR');

/** 한글 입력기의 전각 숫자·기호(１２３，．)를 보통 숫자·기호로 바꿉니다: 지우지 않고 그대로 받게. */
const halfWidth = (raw: string): string => raw.normalize('NFKC');
/** 숫자만 남깁니다(전각 숫자도 보통 숫자로). PIN·연락처 뒤 4자리 칸용 */
export const onlyDigits = (raw: string): string => halfWidth(raw).replace(/[^0-9]/g, '');

/** 금액에 붙어 오는 표기(쉼표·공백·원, 맨 앞의 원화 기호)를 뗍니다. 가운데 낀 ₩('1₩000')는 잘못 적은 값이라 그대로 둡니다. */
const stripMarks = (s: string): string => s.replace(/[,\s원]/g, '').replace(/^[₩￦]/, '');
const KO_UNIT = /[억만천]/;

/**
 * 만·천·억 단위로 적은 금액을 계산합니다('10만원' → 100000, '1억 2천만' → 120000000, '3만5천' → 35000, '1.5만' → 15000).
 * 단위가 없으면 null, 단위가 있는데 이 모양이 아니면 NaN('약 10만'처럼 알아볼 수 없음).
 */
function koreanUnitAmount(raw: string): number | null {
  const t = stripMarks(halfWidth(raw));
  if (!KO_UNIT.test(t)) return null;
  if (!/^(?:\d+(?:\.\d+)?)?(?:[억만천](?:\d+(?:\.\d+)?)?)+$/.test(t)) return NaN;
  let total = 0;
  let group = 0; // 만·억 앞에 모이는 자리(천 단위와 그냥 숫자)
  for (const [, num, unit] of t.matchAll(/(\d+(?:\.\d+)?)?([억만천]|$)/g)) {
    if (!num && !unit) break;
    const n = num ? Number(num) : unit === '천' || group === 0 ? 1 : 0; // '천만'의 만처럼 숫자 없는 단위는 앞자리를 그대로 올림
    if (unit === '천') group += n * 1000;
    else if (unit) {
      total += (group + n) * (unit === '만' ? 1e4 : 1e8);
      group = 0;
    } else group += n;
  }
  return Math.round(total + group);
}

/** 금액 칸에 숫자·쉼표 말고 다른 글자를 넣으려 하면 알릴 말(괜찮으면 null). 앞뒤 공백은 되지만 가운데 공백은 안 됩니다(엑셀의 두 칸 '50000 30000'이 한 금액으로 붙음). */
export const amountInputProblem = (raw: string): string | null =>
  /^[\d,]*$/.test(halfWidth(raw).trim()) ? null : '금액 칸에는 숫자만 넣을 수 있습니다. 지금 들어 있는 금액을 확인하세요.';

/**
 * 금액 칸은 숫자만 받아 천 단위 쉼표로 표기합니다. 다른 글자가 섞인 입력은 통째로 받지 않고 앞의 값(prev)을 그대로 둡니다:
 * 그 글자만 빼고 받으면 붙여넣은 '10만원'이 10원, '15000.00'이 1,500,000원이 되기 때문입니다.
 */
export function formatAmountInput(raw: string, prev = ''): string {
  if (amountInputProblem(raw)) return prev;
  const digits = halfWidth(raw).replace(/[^0-9]/g, '').replace(/^0+(?=\d)/, '').slice(0, MAX_DIGITS);
  if (digits === '') return '';
  return KO_NUMBER.format(Number(digits));
}

/** 쉼표·원·₩·공백이 붙을 수 있는 금액 문자열을 검증합니다(만·천·억 단위도 계산). 빈 값과 0은 'empty'(저장하지 않음)입니다. 10원 단위·최대 1조 원만 받습니다. */
export function parseAmount(raw: string): AmountParse {
  const unit = koreanUnitAmount(raw);
  if (unit !== null && Number.isNaN(unit)) return { kind: 'invalid', reason: '금액을 알아볼 수 없습니다. 숫자나 10만·3만5천처럼 적어 주세요.' };
  if (unit !== null && unit > MAX_AMOUNT) return { kind: 'invalid', reason: '금액이 너무 큽니다.' };
  const trimmed = unit !== null ? String(unit) : stripMarks(halfWidth(raw));
  if (trimmed === '') return { kind: 'empty' };
  if (/^-/.test(trimmed)) return { kind: 'invalid', reason: '음수는 입력할 수 없습니다.' };
  if (/[.]/.test(trimmed)) return { kind: 'invalid', reason: '소수는 입력할 수 없습니다.' };
  if (!/^\d+$/.test(trimmed)) return { kind: 'invalid', reason: '숫자만 입력할 수 있습니다.' };
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value > MAX_AMOUNT) return { kind: 'invalid', reason: '금액이 너무 큽니다.' };
  if (value === 0) return { kind: 'empty' };
  if (value % AMOUNT_UNIT !== 0) return { kind: 'invalid', reason: '금액은 10원 단위로 입력하세요.' };
  return { kind: 'ok', value };
}

/**
 * 금액 단추 누적: 현재 입력값에 단추 금액을 더한 표기를 반환합니다. (예: "100,000" + 100000 → "200,000")
 * 숫자가 없으면 0으로 보고, 더한 값이 1조 원(MAX_AMOUNT)을 넘으면 현재 값을 그대로 둡니다.
 */
export function addQuickAmount(current: string, add: number): string {
  // 숫자만 모아 더합니다(상한을 넘은 입력도 0으로 보지 않고 그대로 두게).
  const sum = (Number(current.replace(/[^0-9]/g, '')) || 0) + add;
  if (!Number.isSafeInteger(sum) || sum > MAX_AMOUNT) return current;
  return formatAmountInput(String(sum));
}

const DIGIT_WORDS = ['', '일', '이', '삼', '사', '오', '육', '칠', '팔', '구'];
const SMALL_UNITS = ['', '십', '백', '천'];
const BIG_UNITS = ['', '만', '억', '조'];

/** 4자리 묶음(0~9999)을 한글로 읽습니다. 십·백·천 앞의 '일'은 생략합니다. (예: 1250 → 천이백오십) */
function readGroup(n: number): string {
  let out = '';
  for (let pos = 3; pos >= 0; pos--) {
    const digit = Math.floor(n / 10 ** pos) % 10;
    if (digit === 0) continue;
    out += (digit === 1 && pos > 0 ? '' : DIGIT_WORDS[digit]) + SMALL_UNITS[pos];
  }
  return out;
}

/**
 * 금액을 한글로 읽어 줍니다. 0을 하나 더 친 입력 실수를 눈으로 잡기 위한 표시용입니다.
 * (예: 100000 → "십만 원", 1250000 → "백이십오만 원", 100000000 → "일억 원")
 */
export function amountToKorean(n: number): string {
  if (!Number.isSafeInteger(n) || n <= 0) return '';
  const parts: string[] = [];
  let rest = n;
  for (let i = 0; rest > 0 && i < BIG_UNITS.length; i++, rest = Math.floor(rest / 10000)) {
    const group = rest % 10000;
    if (group === 0) continue;
    // '만' 단독(1만)은 "만"으로, '억'·'조' 단독은 "일억"처럼 읽습니다.
    const text = i === 1 && group === 1 ? '' : readGroup(group) || '일';
    parts.unshift(text + BIG_UNITS[i]);
  }
  return `${parts.join(' ')} 원`;
}

export const formatWon = (n: number): string => `${KO_NUMBER.format(n)}원`;
export const formatNumber = (n: number): string => KO_NUMBER.format(n);
