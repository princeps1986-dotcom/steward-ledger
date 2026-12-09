import type { AuditLog, BackupEnvelope, BackupPayload, Donation, DonationAuditLog, Member, OfferingType, PeriodDeleteLog } from '../../contexts/types';
import { APP_VERSION, SCHEMA_VERSION } from '../../contexts/types';
import { isValidDateString } from '../domain/dates';
import { stripBirthDate } from '../domain/memberRules';

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 자동 백업(줄 단위 JSON)의 머리글에 들어가는 형식 번호 */
export const NDJSON_VERSION = 4; // 4: 기간 삭제 요약 이력(PERIOD_DELETE)
export const NDJSON_PREFIX = '{"ndjson":'; // v3·v4 모두 줄 단위 형식(번호는 머리줄을 읽어 따로 검사)

/** payload의 JSON 직렬화 문자열에 대한 SHA-256 */
export const computeChecksum = (payload: unknown): Promise<string> => sha256Hex(JSON.stringify(payload));

export type BackupParseResult =
  | { ok: true; envelope: BackupEnvelope; migratedFrom: number | null }
  | { ok: false; error: string };

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const isStr = (v: unknown): v is string => typeof v === 'string';
const YEAR_RE = /^\d{4}$/;

export function isMember(v: unknown): v is Member {
  return isObj(v) && isStr(v.id) && isStr(v.name) && typeof v.isActive === 'boolean';
}
export function isOfferingType(v: unknown): v is OfferingType {
  return isObj(v) && isStr(v.id) && isStr(v.name) && Array.isArray(v.quickAmounts);
}
export function isDonation(v: unknown): v is Donation {
  return (
    isObj(v) &&
    isStr(v.id) &&
    isStr(v.date) &&
    isValidDateString(v.date) && // 형식뿐 아니라 실제로 있는 날짜인지(2025-02-30·2025-13-01 거부)
    (v.memberId === null || isStr(v.memberId)) &&
    isStr(v.offeringTypeId) &&
    Number.isSafeInteger(v.amount) &&
    (v.amount as number) > 0 // 입력·수정 화면(parseAmount)과 같은 규칙: 0원·음수는 없음
  );
}
function isDonationAuditLike(v: unknown): v is DonationAuditLog {
  return isObj(v) && v.action !== 'PERIOD_DELETE' && isStr(v.id) && isStr(v.targetId) && isDonation(v.beforeSnapshot);
}
const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
const YM_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
/** 기간 삭제 요약: 같은 해 안의 달 범위와 0 이상 정수 합계(종류별 합계 포함) */
function isPeriodDeleteLike(v: unknown): v is PeriodDeleteLog {
  return (
    isObj(v) &&
    v.action === 'PERIOD_DELETE' &&
    isStr(v.id) &&
    isStr(v.from) &&
    isStr(v.to) &&
    YM_RE.test(v.from) &&
    YM_RE.test(v.to) &&
    v.from.slice(0, 4) === v.to.slice(0, 4) &&
    v.from <= v.to &&
    isCount(v.count) &&
    isCount(v.amount) &&
    Array.isArray(v.byType) &&
    v.byType.every((t) => isObj(t) && isStr(t.offeringTypeId) && isCount(t.count) && isCount(t.amount))
  );
}
export function isAuditLike(v: unknown): v is AuditLog {
  return isDonationAuditLike(v) || isPeriodDeleteLike(v);
}

/** 연도 샤드 키와 각 레코드의 날짜 연도가 일치하는지까지 확인합니다. */
function validateV2Payload(p: unknown): string | null {
  if (!isObj(p)) return 'payload 형식이 아닙니다.';
  if (!Array.isArray(p.members) || !p.members.every(isMember)) return '성도 명단 형식이 올바르지 않습니다.';
  if (!Array.isArray(p.offeringTypes) || !p.offeringTypes.every(isOfferingType)) return '헌금 종류 형식이 올바르지 않습니다.';
  if (!isObj(p.donationsByYear)) return '헌금 내역 형식이 올바르지 않습니다.';
  for (const [y, list] of Object.entries(p.donationsByYear)) {
    if (!YEAR_RE.test(y) || !Array.isArray(list) || !list.every(isDonation)) return `${y}년 헌금 내역 형식이 올바르지 않습니다.`;
    if (list.some((d) => d.date.slice(0, 4) !== y)) return `${y}년 샤드에 다른 연도 내역이 섞여 있습니다.`;
  }
  if (!isObj(p.auditLogsByYear)) return '감사 로그 형식이 올바르지 않습니다.';
  for (const [y, list] of Object.entries(p.auditLogsByYear)) {
    if (!YEAR_RE.test(y) || !Array.isArray(list) || !list.every(isAuditLike)) return `${y}년 감사 로그 형식이 올바르지 않습니다.`;
  }
  return null;
}

export const fillReason = (logs: AuditLog[]): AuditLog[] =>
  logs.map((l) => (isStr(l.reason) && l.reason.trim() ? l : { ...l, reason: '(사유 미기록)' }));

/**
 * v1 → v2 마이그레이션.
 * v1 가정: payload = { members, offeringTypes, donations: Donation[], auditLogs?: AuditLog[] } (연도 샤딩·묶음 스냅샷 없음)
 * 묶음 스냅샷은 복원 시점의 성도 familyGroupId로 채웁니다(과거 이력이 없으므로 최선의 근사치).
 */
function migrateV1(p: Record<string, unknown>): BackupPayload | string {
  const members = p.members;
  const offeringTypes = p.offeringTypes;
  const donations = p.donations;
  if (!Array.isArray(members) || !members.every(isMember)) return 'v1 성도 명단 형식이 올바르지 않습니다.';
  if (!Array.isArray(offeringTypes) || !offeringTypes.every(isOfferingType)) return 'v1 헌금 종류 형식이 올바르지 않습니다.';
  if (!Array.isArray(donations) || !donations.every(isDonation)) return 'v1 헌금 내역 형식이 올바르지 않습니다.';
  const groupOf = new Map(members.map((m) => [m.id, m.familyGroupId ?? null]));
  const donationsByYear: Record<string, Donation[]> = {};
  for (const d of donations) {
    const y = d.date.slice(0, 4);
    (donationsByYear[y] ??= []).push({
      ...d,
      familyGroupIdSnapshot: d.familyGroupIdSnapshot ?? (d.memberId ? groupOf.get(d.memberId) ?? null : null),
    });
  }
  const auditLogsByYear: Record<string, AuditLog[]> = {};
  const logs = Array.isArray(p.auditLogs) ? p.auditLogs.filter(isDonationAuditLike) : []; // v1에는 기간 삭제 요약이 없음
  for (const l of fillReason(logs) as DonationAuditLog[]) {
    const y = (l.afterSnapshot?.date ?? l.beforeSnapshot.date).slice(0, 4);
    (auditLogsByYear[y] ??= []).push(l);
  }
  return {
    members: members.map((m) => ({ ...m, isFamilyHead: !!m.isFamilyHead })),
    offeringTypes,
    donationsByYear,
    auditLogsByYear,
  };
}

export async function parseAndValidateBackup(text: string): Promise<BackupParseResult> {
  // 한 덩어리 JSON(예전 형식)만 받습니다. 줄 단위 백업(v3)은 streamRestore.ts의 scanBackupFile이 흘려 읽으며 검사합니다.
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'JSON 파일을 읽을 수 없습니다.' };
  }
  if (!isObj(raw) || !isObj(raw.payload)) return { ok: false, error: '백업 파일 형식이 아닙니다.' };
  const version = typeof raw.schemaVersion === 'number' ? raw.schemaVersion : 1;
  if (version > SCHEMA_VERSION) return { ok: false, error: `더 새로운 버전(v${version})의 백업입니다. 앱을 업데이트하세요.` };

  if (isStr(raw.checksum) && raw.checksum) {
    const actual = await computeChecksum(raw.payload);
    if (actual !== raw.checksum) return { ok: false, error: '무결성 검증 실패: 파일이 손상되었거나 변조되었습니다.' };
  } else if (version >= 2) {
    return { ok: false, error: '체크섬이 없는 백업 파일입니다.' };
  }

  let payload: BackupPayload;
  if (version === 1) {
    const migrated = migrateV1(raw.payload);
    if (typeof migrated === 'string') return { ok: false, error: migrated };
    payload = migrated;
  } else {
    const err = validateV2Payload(raw.payload);
    if (err) return { ok: false, error: err };
    const p = raw.payload as unknown as BackupPayload;
    payload = {
      ...p,
      auditLogsByYear: Object.fromEntries(Object.entries(p.auditLogsByYear).map(([y, l]) => [y, fillReason(l)])),
    };
  }

  payload = { ...payload, members: stripBirthDate(payload.members).members }; // 옛 백업의 생년월일은 가져오지 않습니다.

  return {
    ok: true,
    migratedFrom: version === SCHEMA_VERSION ? null : version,
    envelope: {
      appVersion: isStr(raw.appVersion) ? raw.appVersion : APP_VERSION,
      schemaVersion: SCHEMA_VERSION,
      exportedAt: isStr(raw.exportedAt) ? raw.exportedAt : new Date().toISOString(),
      checksum: await computeChecksum(payload),
      payload,
    },
  };
}
