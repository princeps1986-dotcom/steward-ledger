import type { ChurchInfo, Donation } from '../../contexts/types';

/** 「법인세법 시행규칙」 별지 제63호의3서식. 서식이 개정되면 여기만 고칩니다. */
export const RECEIPT_FORM_HEADER = '■ 법인세법 시행규칙 [별지 제63호의3서식] <개정 2026. 1. 2.>';
export const RECEIPT_REQUEST_TEXT =
  '「소득세법」 제34조, 「조세특례제한법」 제58조ㆍ제76조ㆍ제88조의4 및 「법인세법」 제24조에 따른 기부금을 위와 같이 기부하였음을 증명하여 주시기 바랍니다.';
export const RECEIPT_ISSUE_TEXT = '위와 같이 기부금을 기부받았음을 증명합니다.';
/** 종교단체 일반기부금 코드(작성방법 3번) */
export const RELIGIOUS_DONATION_CODE = '41';
export const DEFAULT_LEGAL_BASIS = '「법인세법 시행령」 제39조제1항제1호마목';

export const EMPTY_CHURCH_INFO: ChurchInfo = { name: '', address: '', registrationNo: '', legalBasis: DEFAULT_LEGAL_BASIS, pastorName: '' };

const FIELD_LABELS: [keyof ChurchInfo, string][] = [
  ['name', '단체명'],
  ['address', '소재지'],
  ['registrationNo', '사업자등록번호(고유번호)'],
  ['legalBasis', '근거법령'],
  ['pastorName', '담임목사 성명'],
  ['sealImage', '교회 직인'],
  ['pastorSealImage', '담임목사 도장'],
];

/** 사업자등록번호(고유번호) 입력값을 숫자 10자리까지 받아 000-00-00000 모양으로 맞춥니다(입력 중에도 씀). */
export function formatRegistrationNo(input: string): string {
  const d = input.replace(/\D/g, '').slice(0, 10);
  return [d.slice(0, 3), d.slice(3, 5), d.slice(5)].filter(Boolean).join('-');
}

/** 사업자등록번호(고유번호)가 10자리이고 마지막 검증 숫자가 맞으면 true(국세청 검증 방식) */
export function isValidRegistrationNo(value: string): boolean {
  const d = value.replace(/\D/g, '');
  if (d.length !== 10) return false;
  const n = [...d].map(Number);
  const w = [1, 3, 7, 1, 3, 7, 1, 3, 5];
  const sum = w.reduce((s, x, i) => s + x * n[i], 0) + Math.floor((n[8] * 5) / 10);
  return (10 - (sum % 10)) % 10 === n[9];
}

/** 영수증 인쇄 전에 알려 줄 빠진 교회 정보 이름들 */
export function missingChurchFields(info: ChurchInfo | undefined): string[] {
  return FIELD_LABELS.filter(([k]) => !info?.[k]?.trim()).map(([, label]) => label);
}

/** 부분 합계·잘못된 명의로 인쇄하지 않도록 발급을 막는 사유(없으면 null). 교회 정보가 빠진 것은 막지 않고 인쇄 때 확인합니다. */
export function receiptBlockReason(s: { loading: boolean; failed: boolean; family: boolean; currentBasis: boolean; donorName: string; total: number; confirmed: boolean }): string | null {
  if (s.failed) return '헌금 내역을 읽지 못했습니다. 화면을 다시 열어 주세요.';
  if (s.loading) return '헌금 내역을 불러오는 중입니다.';
  if (s.family && !s.currentBasis) return "대표자 합산 영수증은 '현재 묶음 기준'에서만 발급할 수 있습니다.";
  if (!s.donorName) return '현재 대표자가 없어 합산 영수증을 발급할 수 없습니다.';
  if (s.total <= 0) return '포함한 헌금이 없어 발급할 수 없습니다(합계 0원).';
  if (s.family && !s.confirmed) return '성도별 금액을 확인하고 아래 확인란을 체크하세요.';
  return null;
}

/** A4 한 장에 들어가는 기부내용 줄 수(합계 줄 제외). 넘치면 뒤쪽 종류를 '기타'로 묶습니다. */
export const MAX_RECEIPT_LINES = 8;

export interface ReceiptLine {
  name: string;
  count: number;
  amount: number;
}

/** 기부내용 표: 포함한 헌금 종류마다 한 줄(종류 순서 유지, 0원 제외). 줄이 넘치면 마지막 줄을 '기타(○○ 외 N종)'으로 합칩니다. */
export function receiptLines(byType: readonly { id: string; name: string; count: number; amount: number }[], excludedTypeIds: ReadonlySet<string>, max = MAX_RECEIPT_LINES): ReceiptLine[] {
  const lines = byType.filter((t) => !excludedTypeIds.has(t.id) && t.amount > 0).map(({ name, count, amount }) => ({ name, count, amount }));
  if (lines.length <= max) return lines;
  const rest = lines.slice(max - 1);
  return [
    ...lines.slice(0, max - 1),
    { name: `기타(${rest[0].name} 외 ${rest.length - 1}종)`, count: rest.reduce((s, l) => s + l.count, 0), amount: rest.reduce((s, l) => s + l.amount, 0) },
  ];
}

/** 연간 합계 1줄의 연월일 */
export const receiptPeriod = (year: string): string => `${year}.01.01 ~ ${year}.12.31`;

/** 제외한 헌금 종류를 뺀 합계와 성도별 소계(대표자 합산 확인용, 금액 큰 순) */
export function receiptTotals(donations: readonly Donation[], excludedTypeIds: ReadonlySet<string>): { total: number; byMember: { memberId: string | null; name: string; amount: number }[] } {
  const map = new Map<string, { memberId: string | null; name: string; amount: number }>();
  let total = 0;
  for (const d of donations) {
    if (excludedTypeIds.has(d.offeringTypeId)) continue;
    total += d.amount;
    const key = d.memberId ?? `name:${d.donorDisplayName}`;
    const cur = map.get(key) ?? { memberId: d.memberId, name: d.donorDisplayName, amount: 0 };
    cur.amount += d.amount;
    map.set(key, cur);
  }
  return { total, byMember: [...map.values()].sort((a, b) => b.amount - a.amount) };
}
