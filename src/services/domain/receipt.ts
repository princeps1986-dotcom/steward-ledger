import type { ChurchInfo, Donation, Member, OfferingType } from '../../contexts/types';
import { onlyDigits } from './amount';
import { compareFixed, compareKo } from './compare';
import { familyKeyOf } from './family';
import { currentHeadOf, registeredDateOf } from './memberRules';
import { normalizePosition } from './positions';

/** 「법인세법 시행규칙」 별지 제63호의3서식. 서식이 개정되면 여기만 고칩니다. */
export const RECEIPT_FORM_HEADER = '■ 법인세법 시행규칙 [별지 제63호의3서식] <개정 2026. 1. 2.>';
export const RECEIPT_REQUEST_TEXT =
  '「소득세법」 제34조, 「조세특례제한법」 제58조ㆍ제76조ㆍ제88조의4 및 「법인세법」 제24조에 따른 기부금을 위와 같이 기부하였음을 증명하여 주시기 바랍니다.';
export const RECEIPT_ISSUE_TEXT = '위와 같이 기부금을 기부받았음을 증명합니다.';
/** 종교단체 일반기부금 코드(작성방법 3번) */
export const RELIGIOUS_DONATION_CODE = '41';
const DEFAULT_LEGAL_BASIS = '「법인세법 시행령」 제39조제1항제1호마목';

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
  const d = onlyDigits(input).slice(0, 10);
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

interface ReceiptTypeSum {
  id: string;
  name: string;
  amount: number;
  count: number;
}

/** 헌금 종류별 합계·건수(헌금 종류 순서). 개인별 탭과 일괄 발급이 같이 씁니다. */
export function receiptByType(donations: readonly Donation[], typeById: ReadonlyMap<string, OfferingType>): ReceiptTypeSum[] {
  const map = new Map<string, { amount: number; count: number }>();
  for (const d of donations) {
    const t = map.get(d.offeringTypeId) ?? { amount: 0, count: 0 };
    map.set(d.offeringTypeId, { amount: t.amount + d.amount, count: t.count + 1 });
  }
  return [...map.entries()]
    .map(([id, { amount, count }]) => ({ id, name: typeById.get(id)?.name ?? '(삭제된 종류)', amount, count, sort: typeById.get(id)?.sortOrder ?? 999 }))
    .sort((a, b) => a.sort - b.sort)
    .map(({ id, name, amount, count }) => ({ id, name, amount, count }));
}

export type BulkReceiptMode = 'PERSON' | 'FAMILY';

/** 일괄 발급 대상 한 명(개인) 또는 한 묶음(대표자 합산) */
interface BulkReceiptTarget {
  key: string;
  /** 명의자 성도 id(대표자 없는 묶음은 null) */
  holderId: string | null;
  /** 영수증 명의: 개인은 본인, 대표자 합산은 현재 대표자(없으면 '') */
  donorName: string;
  phoneLast4: string;
  donations: Donation[];
  byType: ReceiptTypeSum[];
}

/**
 * 일괄 발급 대상: 무명/방문자를 빼고 개인(memberId) 또는 현재 묶음(familyKeyOf CURRENT)으로 묶습니다.
 * 묶음이 없는 성도는 본인 명의 1인 묶음. 순서는 명의 가나다 → 연락처 뒷4자리(있는 사람 먼저) → 성도·묶음 id(동명이인의 `_2` 폴더가 실행마다 바뀌지 않게).
 */
export function bulkReceiptTargets(
  donations: readonly Donation[],
  members: readonly Member[],
  memberById: ReadonlyMap<string, Member>,
  typeById: ReadonlyMap<string, OfferingType>,
  mode: BulkReceiptMode,
): BulkReceiptTarget[] {
  const groups = new Map<string, Donation[]>();
  for (const d of donations) {
    if (d.memberId === null) continue;
    const key = mode === 'PERSON' ? d.memberId : familyKeyOf(d, 'CURRENT', memberById as Map<string, Member>);
    if (!key) continue;
    const list = groups.get(key);
    if (list) list.push(d);
    else groups.set(key, [d]);
  }
  const holderOf = (key: string): Member | undefined => {
    if (mode === 'PERSON') return memberById.get(key);
    if (key.startsWith('solo:')) return memberById.get(key.slice(5));
    return currentHeadOf(members as Member[], key);
  };
  return [...groups.entries()]
    .map(([key, list]) => {
      const holder = holderOf(key);
      return { key, holderId: holder?.id ?? null, donorName: holder?.name ?? '', phoneLast4: holder?.phoneLast4 ?? '', donations: list, byType: receiptByType(list, typeById) };
    })
    .sort((a, b) => compareKo(a.donorName, b.donorName) || (a.phoneLast4 === b.phoneLast4 ? 0 : !a.phoneLast4 ? 1 : !b.phoneLast4 ? -1 : compareFixed(a.phoneLast4, b.phoneLast4)) || compareFixed(a.key, b.key));
}

/** 동명이인인데 연락처 뒷4자리가 없으면 등록일(구별용), 아니면 빈 문자열 */
export const dupRegisteredDate = (m: Member | undefined, dupNames: ReadonlySet<string>): string =>
  m && !m.phoneLast4 && dupNames.has(m.name.replace(/\s/g, '')) ? registeredDateOf(m) : '';

/**
 * 일괄 발급 목록의 성명 옆 구별 표시: 연락처 뒷4자리 · 직분. 동명이인인데 뒷4자리가 없으면 등록일도 붙여
 * 목록에서 누구인지 고를 수 있게 합니다(예: `집사 · 등록 2024-03-01`).
 */
export function bulkReceiptTag(m: Member | undefined, dupNames: ReadonlySet<string>): string {
  if (!m) return '';
  const reg = dupRegisteredDate(m, dupNames);
  return [m.phoneLast4 ?? '', normalizePosition(m.position), reg ? `등록 ${reg}` : ''].filter(Boolean).join(' · ');
}

/** 폴더 이름 조각: 공백·파일 이름에 못 쓰는 문자는 _로, Windows가 거부하는 끝 마침표는 지우고, 장치 이름(CON·NUL·COM1 등)이면 뒤에 _를 붙임 */
const folderPart = (s: string): string => {
  const name = s.trim().replace(/[\\/:*?"<>|\u0000-\u001f\s]+/g, '_').replace(/\.+$/, '') || '_';
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name) ? `${name}_` : name;
};
/** 파일 이름 조각: 못 쓰는 문자만 _로(기존 한 장 발급과 같음) */
export const filePart = (s: string): string => s.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\.+$/, '') || '_';

/** 성도별 PDF의 윗 폴더 이름: 2026_기부금_영수증(시연 데이터면 시연용_ 붙임) */
export const bulkReceiptTopFolder = (year: string, demo: boolean): string => `${demo ? '시연용_' : ''}${year}_기부금_영수증`;

/**
 * 성도별 PDF 저장 위치: 성도 폴더 `이름_뒷4자리`(없으면 동명이인은 `이름_등록일`, 아니면 이름), 파일 `기부금영수증_연도_뒷4자리_이름.pdf`.
 * 등록일은 실행마다 바뀌지 않아, 대상이 달라져도 같은 사람은 같은 폴더에 들어갑니다.
 * 그래도 폴더 이름이 겹치면(같은 날 등록한 동명이인) 두 번째부터 `_2`, `_3`을 붙여 다른 사람 파일이 섞이지 않게 합니다.
 */
export function bulkReceiptPaths(targets: readonly { donorName: string; phoneLast4: string; registered?: string }[], year: string, demo: boolean): { folder: string; file: string }[] {
  const seen = new Map<string, number>();
  return targets.map(({ donorName, phoneLast4, registered }) => {
    const base = folderPart(phoneLast4 ? `${donorName}_${phoneLast4}` : registered ? `${donorName}_${registered}` : donorName);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    const mid = phoneLast4 ? `${filePart(phoneLast4)}_` : '';
    return { folder: n === 1 ? base : `${base}_${n}`, file: `${demo ? '시연용_' : ''}기부금영수증_${year}_${mid}${filePart(donorName)}.pdf` };
  });
}
