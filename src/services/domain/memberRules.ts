import type { Member } from '../../contexts/types';
import { onlyDigits } from './amount';
import { formatDateTime, isValidDateString, todayString } from './dates';
import { newId, nowIso } from './ids';
import { normalizePosition } from './positions';

export interface MemberDraft {
  name: string;
  position: string;
  phoneLast4: string;
  isFamilyHead: boolean;
  /** 구성원일 때 연결할 대표자의 Member.id ('' = 연결 없음) */
  headMemberId: string;
  /** 등록일 YYYY-MM-DD ('' = 새 등록 시 오늘 날짜) */
  registeredAt: string;
}

export const EMPTY_MEMBER_DRAFT: MemberDraft = {
  name: '',
  position: '',
  phoneLast4: '',
  isFamilyHead: false,
  headMemberId: '',
  registeredAt: '',
};

export type MemberSaveResult = { ok: true; members: Member[]; saved: Member } | { ok: false; error: string };

function validateDraft(d: MemberDraft): string | null {
  if (!d.name.trim()) return '이름을 입력하세요.';
  if (d.phoneLast4 && !/^\d{4}$/.test(d.phoneLast4)) return '연락처 뒷자리는 숫자 4자리입니다.';
  if (d.registeredAt && !isValidDateString(d.registeredAt)) return '등록일이 올바른 날짜가 아닙니다.';
  return null;
}

/** 화면에 보여 줄 등록일. 등록일이 없는 기존 성도는 처음 저장된 날짜(createdAt, 서울 기준)로 대신합니다. */
export function registeredDateOf(m: Member): string {
  return m.registeredAt ?? (m.createdAt ? formatDateTime(m.createdAt).slice(0, 10) : '');
}

/** 옛 데이터에 남은 생년월일(개인정보)을 뺍니다. 바뀐 게 없으면 같은 배열과 changed=false를 돌려줍니다. */
export function stripBirthDate(members: Member[]): { members: Member[]; changed: boolean } {
  let changed = false;
  const out = members.map((m) => {
    if (!('birthDate' in m)) return m;
    changed = true;
    const { birthDate: _removed, ...rest } = m as Member & { birthDate?: unknown };
    return rest;
  });
  return { members: changed ? out : members, changed };
}

/**
 * 묶음의 현재 대표자. 화면·영수증 명의는 모두 여기서 정합니다.
 * 활성 구성원이 있는데 활성 대표자가 없으면 다른 사람을 대신 고르지 않고 '대표자 없음'(undefined)으로 둡니다: 명의는 사람이 정해야 하고, 어떤 길(수정·복원·옛 데이터)로 생겼든 틀린 명의가 나가지 않게.
 * 모두 비활성인 묶음은 지난 영수증을 낼 수 있게 비활성 대표자를 씁니다.
 */
export function currentHeadOf(members: Member[], groupId: string): Member | undefined {
  const family = members.filter((m) => m.familyGroupId === groupId);
  const heads = family.filter((m) => m.isFamilyHead);
  return heads.find((m) => m.isActive) ?? (family.some((m) => m.isActive) ? undefined : heads[0]);
}

/** 편집 폼 초기값으로 쓰는 현재 연결 대표자 id */
export function linkedHeadIdOf(members: Member[], m: Member): string {
  if (m.isFamilyHead || !m.familyGroupId) return '';
  return currentHeadOf(members, m.familyGroupId)?.id ?? '';
}

/**
 * 이름 등 글자 정리: 맥에서 온 풀린 한글은 붙이고(NFC), 웹·메신저에서 복사할 때 섞여 오는 보이지 않는 글자(폭 없는 공백 등)는 지웁니다.
 * 안 지우면 겉보기가 같은 '김철수'가 다른 사람으로 저장·비교됩니다.
 */
export const cleanText = (s: string): string => s.normalize('NFC').replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, '');

/** 이름·종류 비교용: 띄어쓰기를 모두 뺍니다('김 철수'와 '김철수'는 같은 이름). 검색·불러오기·백업 합치기가 함께 씁니다. */
// cleanText: 맥에서 온 풀린 한글, 복사해 온 보이지 않는 글자가 섞여도 겉보기가 같으면 같은 이름으로 봅니다.
export const compact = (s: string): string => cleanText(s).replace(/\s/g, '');

/** 연락처 칸에 넣은 값 → 뒷 4자리. 전화번호 전체를 붙여넣으면 마지막 4자리를 쓰고, 4자리 뒤에 한 글자를 더 치면 그 글자만 버립니다. */
export function phoneLast4Of(raw: string): string {
  const d = onlyDigits(raw);
  return d.length > 5 ? d.slice(-4) : d.slice(0, 4);
}

/** 이름과 연락처 뒷 4자리가 모두 같은 다른 성도(비활성 포함)가 있으면 안내 문구. 연락처가 없으면 동명이인일 수 있어 막지 않습니다. */
function duplicateError(members: readonly Member[], d: MemberDraft, editingId?: string): string | null {
  if (!d.phoneLast4) return null;
  const key = compact(d.name);
  const same = (m: Member) => m.phoneLast4 === d.phoneLast4 && compact(m.name) === key;
  const me = members.find((m) => m.id === editingId);
  if (me && same(me)) return null; // 이름·연락처를 바꾸지 않은 수정: 예전에 이미 겹쳐 등록된 성도도 직분·묶음은 고칠 수 있게
  const other = members.find(same);
  if (!other) return null;
  return `이름과 연락처 뒷자리가 같은 성도가 이미 있습니다: ${other.name} (${d.phoneLast4})${other.isActive ? '' : ' — 비활성 성도입니다. 성도 정보에서 [비활성 성도 포함]을 켜고 [복구]하세요.'}`;
}

function base(d: MemberDraft): Pick<Member, 'name' | 'position' | 'phoneLast4'> {
  return {
    name: cleanText(d.name).trim(),
    position: normalizePosition(d.position),
    phoneLast4: d.phoneLast4 || undefined,
  };
}

/** 새 묶음 번호: 본인 id. 대표자를 넘기고 나온 성도는 본인 id를 예전 묶음이 아직 쓰고 있으므로 새 번호를 줍니다(두 가정의 헌금이 합쳐지지 않게). */
const newGroupId = (list: readonly Member[], m: Member): string => (list.some((o) => o.id !== m.id && o.familyGroupId === m.id) ? newId() : m.id);

/**
 * 성도 저장 규칙 (PRD §3.2 합산 묶음 규칙)
 * - 이름과 연락처 뒷 4자리가 모두 같은 성도가 있으면 불가
 * - 대표자 지정: 그룹이 없으면 familyGroupId = 본인 id(예전 묶음이 쓰고 있으면 새 번호)
 * - 기존 그룹 구성원을 대표자로 지정: 그룹 ID는 유지하고 isFamilyHead만 이전(비활성 성도는 활성 구성원이 있으면 불가)
 * - 구성원이 남아 있는 대표자는 해제 불가(묶음에 다른 활성 대표자가 있으면 가능)
 */
export function applyMemberSave(members: Member[], draft: MemberDraft, editingId?: string): MemberSaveResult {
  const err = validateDraft(draft) ?? duplicateError(members, draft, editingId);
  if (err) return { ok: false, error: err };
  const now = nowIso();
  // 배열만 복사하고, 바꾸는 성도만 그 자리에서 복사합니다(불러오기처럼 여러 번 부를 때 전체를 매번 복사하지 않도록).
  const list = [...members];
  const own = (i: number): Member => (list[i] = { ...list[i] });
  const headIdx = draft.headMemberId ? list.findIndex((m) => m.id === draft.headMemberId) : -1;
  if (draft.headMemberId && headIdx < 0) return { ok: false, error: '연결할 대표자를 찾을 수 없습니다.' };
  const head = headIdx >= 0 ? list[headIdx] : undefined;

  const ensureHeadGroup = (): string => {
    if (list[headIdx].familyGroupId) return list[headIdx].familyGroupId!;
    const h = own(headIdx);
    h.familyGroupId = newGroupId(list, h);
    h.updatedAt = now;
    return h.familyGroupId;
  };

  if (!editingId) {
    const id = newId();
    const m: Member = {
      id,
      ...base(draft),
      isFamilyHead: draft.isFamilyHead,
      familyGroupId: draft.isFamilyHead ? id : head ? ensureHeadGroup() : undefined,
      isActive: true,
      registeredAt: draft.registeredAt || todayString(),
      createdAt: now,
      updatedAt: now,
    };
    list.push(m);
    return { ok: true, members: list, saved: m };
  }

  const idx = list.findIndex((x) => x.id === editingId);
  if (idx < 0) return { ok: false, error: '성도를 찾을 수 없습니다.' };
  if (head && head.id === editingId) return { ok: false, error: '본인을 대표자로 연결할 수 없습니다.' };
  const m = own(idx);
  Object.assign(m, base(draft), { updatedAt: now });
  if (draft.registeredAt) m.registeredAt = draft.registeredAt;

  if (draft.isFamilyHead && !m.isFamilyHead) {
    if (m.familyGroupId) {
      // 활성 구성원이 있는 대표자를 비활성화하지 못하는 것과 같은 규칙(canDeactivate)
      if (!m.isActive && canDeactivate(list, { ...m, isFamilyHead: true })) return { ok: false, error: '비활성 성도는 활성 구성원이 있는 묶음의 대표자가 될 수 없습니다. 먼저 성도를 복구하세요.' };
      // 대표자 변경: 그룹 ID 유지, 기존 대표자 플래그 해제
      list.forEach((o, i) => {
        if (o.id !== m.id && o.familyGroupId === m.familyGroupId && o.isFamilyHead) Object.assign(own(i), { isFamilyHead: false, updatedAt: now });
      });
    } else {
      m.familyGroupId = newGroupId(list, m);
    }
    m.isFamilyHead = true;
  } else if (!draft.isFamilyHead && m.isFamilyHead) {
    // 비활성 구성원도 셉니다: 해제하면 그 구성원이 대표자 없는 묶음에 남기 때문입니다.
    const others = list.filter((o) => o.id !== m.id && o.familyGroupId && o.familyGroupId === m.familyGroupId);
    if (others.length > 0 && !others.some((o) => o.isFamilyHead && o.isActive)) {
      const hint = others.every((o) => !o.isActive) ? ' 남은 구성원은 비활성 성도입니다. [비활성 성도 포함]을 켜면 보입니다.' : '';
      return { ok: false, error: `구성원이 있는 대표자는 해제할 수 없습니다. 다른 구성원을 대표자로 지정하세요.${hint}` };
    }
    m.isFamilyHead = false;
    m.familyGroupId = head ? ensureHeadGroup() : undefined;
  } else if (!draft.isFamilyHead && draft.headMemberId !== linkedHeadIdOf(members, m)) {
    // 연결을 그대로 둔 수정은 묶음을 건드리지 않습니다(대표자 없는 묶음의 성도가 이름만 고쳐도 묶음에서 빠지지 않게).
    m.familyGroupId = head ? ensureHeadGroup() : undefined;
  }
  return { ok: true, members: list, saved: m };
}

/** 비활성화(Soft Delete) 가능 여부 */
export function canDeactivate(members: Member[], m: Member): string | null {
  if (!m.isFamilyHead || !m.familyGroupId) return null;
  const others = members.filter((o) => o.id !== m.id && o.isActive && o.familyGroupId === m.familyGroupId);
  return others.length > 0 ? '구성원이 있는 대표자입니다. 먼저 다른 구성원을 대표자로 지정하세요.' : null;
}
