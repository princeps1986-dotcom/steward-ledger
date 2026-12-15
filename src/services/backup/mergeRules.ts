import type { AuditLog, BackupPayload, Donation, Member, OfferingType } from '../../contexts/types';
import { newId } from '../domain/ids';
import { compact } from '../domain/memberRules';

/**
 * 다른 PC에서 만든 백업을 [선택한 연도만 교체]로 합칠 때, 같은 성도·헌금 종류가 중복되지 않도록
 * 백업의 id를 현재 PC의 id로 대응시키는 규칙(순수 함수).
 *
 * - 헌금 종류: id가 같거나, 이름이 같으면 같은 종류. 이름·연락처는 띄어쓰기를 빼고 비교합니다(불러오기와 같은 규칙).
 * - 성도: id가 같거나, 이름 + 연락처 뒷4자리가 모두 같으면 같은 사람.
 *   이름만 같고 연락처가 다르거나 없으면 동명이인일 수 있으므로 합치지 않고 새 성도로 추가합니다.
 */
export interface MergePlan {
  /** 백업 성도 id → 현재 성도 id (대응된 항목만) */
  memberIdMap: Map<string, string>;
  /** 백업 헌금 종류 id → 현재 종류 id (대응된 항목만) */
  typeIdMap: Map<string, string>;
  /** 백업 성도 id → 그 성도가 이 PC에서 속한 묶음 번호(대표자를 바꿨으면 성도 id와 다름). 헌금·성도의 묶음 값을 바꿀 때 씁니다. */
  groupIdMap: Map<string, string>;
  /** 현재 데이터에 새로 추가할 성도(familyGroupId는 대응 결과가 반영됨) */
  addMembers: Member[];
  /** 현재 데이터에 새로 추가할 헌금 종류 */
  addTypes: OfferingType[];
  /** 새로 추가되는 성도 중 현재 데이터에 같은 이름이 이미 있는 성도 수(동명이인 가능) */
  sameNameAdded: number;
}

const norm = (s: string | undefined): string => compact(s ?? '');

/** overwriteMembers: 성도를 백업 내용으로 덮어쓰는 복원. 백업에서 따로인 두 묶음이 이 PC의 한 묶음에 대응되면 하나는 백업 번호를 써 따로 둡니다. */
export function planMerge(current: { members: readonly Member[]; offeringTypes: readonly OfferingType[] }, backup: Pick<BackupPayload, 'members' | 'offeringTypes'>, overwriteMembers = false): MergePlan {
  const typeIdMap = new Map<string, string>();
  const addTypes: OfferingType[] = [];
  const curTypeById = new Set(current.offeringTypes.map((t) => t.id));
  const curTypeByName = new Map<string, OfferingType>();
  for (const t of current.offeringTypes) if (!curTypeByName.has(norm(t.name))) curTypeByName.set(norm(t.name), t);
  for (const t of backup.offeringTypes) {
    if (curTypeById.has(t.id)) continue; // 같은 id: 그대로 사용
    const same = curTypeByName.get(norm(t.name));
    if (same) typeIdMap.set(t.id, same.id);
    else addTypes.push(t);
  }

  const memberIdMap = new Map<string, string>();
  const curMemberById = new Set(current.members.map((m) => m.id));
  const curByKey = new Map<string, Member>();
  const curNames = new Set<string>();
  for (const m of current.members) {
    curNames.add(norm(m.name));
    if (norm(m.phoneLast4)) {
      const k = `${norm(m.name)}|${norm(m.phoneLast4)}`;
      if (!curByKey.has(k)) curByKey.set(k, m);
    }
  }
  const added: Member[] = [];
  let sameNameAdded = 0;
  for (const m of backup.members) {
    if (curMemberById.has(m.id)) continue;
    const same = norm(m.phoneLast4) ? curByKey.get(`${norm(m.name)}|${norm(m.phoneLast4)}`) : undefined;
    if (same) memberIdMap.set(m.id, same.id);
    else {
      added.push(m);
      if (curNames.has(norm(m.name))) sameNameAdded++;
    }
  }
  // 묶음 번호는 처음 대표자의 id라, 그 사람이 나가도 묶음은 그 번호를 계속 씁니다. 그래서 번호가 아니라 백업의 가정마다 '지금 대표자'를 따라 갈 묶음을 한 번만 정합니다.
  const curGroupOf = new Map(current.members.map((m) => [m.id, m.familyGroupId]));
  const curHeads = new Set(current.members.filter((m) => m.isFamilyHead).map((m) => m.id));
  const families = new Map<string, Member[]>();
  for (const m of backup.members) if (m.familyGroupId) families.set(m.familyGroupId, [...(families.get(m.familyGroupId) ?? []), m]);
  // 가정이 없는 번호(예전 헌금의 묶음 값에만 남음)는 그 성도가 지금 속한 묶음으로 바꿉니다.
  const groupIdMap = new Map([...memberIdMap].filter(([from]) => !families.has(from)).map(([from, to]) => [from, curGroupOf.get(to) ?? to]));
  const moves = [...families].map(([from, family]) => {
    const heads = family.filter((m) => m.isFamilyHead);
    const ids = heads.flatMap((m) => memberIdMap.get(m.id) ?? []);
    // 대응된 대표자(이 PC에서도 대표자인 사람 먼저). 없으면 번호 주인이 아직 그 가정에 있거나 대표자가 없는 가정일 때만 번호 주인
    const rep = ids.find((id) => curHeads.has(id)) ?? ids[0] ?? (!heads.length || family.some((m) => m.id === from) ? memberIdMap.get(from) : undefined);
    // 대응이 없으면 백업 번호 그대로(번호가 같으면 같은 묶음으로 봄), 혼자인 성도면 본인 id. 그 번호를 이 PC의 남의 가정이 쓰고 있으면 백업 번호(새로 만들지 않아야 여러 해를 나눠 복원해도 같은 값).
    const mine = new Set(family.map((m) => memberIdMap.get(m.id) ?? m.id));
    const to = !rep ? from : (curGroupOf.get(rep) ?? (current.members.some((m) => m.familyGroupId === rep && !mine.has(m.id)) ? from : rep));
    return { from, to, order: !rep ? 0 : curHeads.has(rep) ? 1 : 2 };
  });
  // 덮어쓸 때는 백업에서 따로인 가정이 한 묶음에 모이지 않게, 이미 쓰인 묶음이면 백업 번호를 씁니다(번호가 그대로인 가정, 이 PC의 대표자 순으로 먼저).
  const taken = new Set<string>();
  for (const { from, to } of moves.sort((a, b) => a.order - b.order)) {
    const group = overwriteMembers ? ([to, from].find((g) => !taken.has(g)) ?? newId()) : to;
    taken.add(group);
    if (group !== from) groupIdMap.set(from, group);
  }
  const addMembers = added.map((m) => {
    const group = (m.familyGroupId && groupIdMap.get(m.familyGroupId)) || m.familyGroupId;
    return group === m.familyGroupId ? m : { ...m, familyGroupId: group };
  });
  return { memberIdMap, groupIdMap, typeIdMap, addMembers, addTypes, sameNameAdded };
}

function remapDonation(d: Donation, plan: MergePlan): Donation {
  const memberId = d.memberId ? (plan.memberIdMap.get(d.memberId) ?? d.memberId) : d.memberId;
  const family = d.familyGroupIdSnapshot ? (plan.groupIdMap.get(d.familyGroupIdSnapshot) ?? d.familyGroupIdSnapshot) : d.familyGroupIdSnapshot;
  const typeId = plan.typeIdMap.get(d.offeringTypeId) ?? d.offeringTypeId;
  if (memberId === d.memberId && family === d.familyGroupIdSnapshot && typeId === d.offeringTypeId) return d;
  return { ...d, memberId, familyGroupIdSnapshot: family, offeringTypeId: typeId };
}

export function remapDonations(list: readonly Donation[], plan: MergePlan): Donation[] {
  if (plan.memberIdMap.size === 0 && plan.typeIdMap.size === 0) return list as Donation[];
  return list.map((d) => remapDonation(d, plan));
}

export function remapAudits(list: readonly AuditLog[], plan: MergePlan): AuditLog[] {
  if (plan.memberIdMap.size === 0 && plan.typeIdMap.size === 0) return list as AuditLog[];
  return list.map((a) =>
    a.action === 'PERIOD_DELETE'
      ? { ...a, byType: a.byType.map((t) => ({ ...t, offeringTypeId: plan.typeIdMap.get(t.offeringTypeId) ?? t.offeringTypeId })) }
      : {
          ...a,
          beforeSnapshot: remapDonation(a.beforeSnapshot, plan),
          afterSnapshot: a.afterSnapshot ? remapDonation(a.afterSnapshot, plan) : a.afterSnapshot,
        },
  );
}

/** 복원할 때 현재 성도·헌금 종류를 백업 내용으로 덮어쓸지(기본: 덮어쓰지 않고 백업에만 있는 항목만 추가) */
export interface RestoreOverwrite {
  members?: boolean;
  types?: boolean;
}

/** 묶음마다 대표자를 한 명만 남깁니다: 활성 대표자가 먼저, 그다음 preferred(이쪽 내용을 남기기로 한 성도), 그다음 목록 순서. */
function oneHeadPerGroup(members: Member[], preferred: ReadonlySet<string>): Member[] {
  const rank = (m: Member) => (m.isActive ? 2 : 0) + (preferred.has(m.id) ? 1 : 0);
  const headOf = new Map<string, Member>();
  for (const m of members) {
    if (!m.isFamilyHead || !m.familyGroupId) continue;
    const cur = headOf.get(m.familyGroupId);
    if (!cur || rank(m) > rank(cur)) headOf.set(m.familyGroupId, m);
  }
  return members.map((m) => (m.isFamilyHead && m.familyGroupId && headOf.get(m.familyGroupId) !== m ? { ...m, isFamilyHead: false } : m));
}

/**
 * 복원 후의 성도·헌금 종류 목록: 백업에만 있는 항목을 추가하고, 덮어쓰기를 고른 쪽은 백업과 같은 항목(id 또는 대응 규칙)을
 * 백업 내용으로 바꿉니다(id는 현재 것 유지 → 다른 연도 헌금의 연결이 그대로). 백업에 없는 현재 항목은 지우지 않습니다.
 * 합친 묶음에 대표자가 둘이면 현재 대표자를(성도를 덮어쓰면 백업의 대표자를) 남깁니다.
 */
export function restoredLists(
  current: { members: readonly Member[]; offeringTypes: readonly OfferingType[] },
  backup: Pick<BackupPayload, 'members' | 'offeringTypes'>,
  plan: MergePlan,
  overwrite: RestoreOverwrite = {},
): { members: Member[]; offeringTypes: OfferingType[]; updatedMembers: number; updatedTypes: number } {
  const replace = <T extends { id: string }>(cur: readonly T[], from: readonly T[], idMap: Map<string, string>, fix: (x: T) => T): [T[], number] => {
    const byCurId = new Map(from.map((b) => [idMap.get(b.id) ?? b.id, b]));
    let n = 0;
    const list = cur.map((c) => {
      const b = byCurId.get(c.id);
      if (!b) return c;
      n++;
      return fix({ ...b, id: c.id });
    });
    return [list, n];
  };
  const [members, updatedMembers] = overwrite.members
    ? replace(current.members, backup.members, plan.memberIdMap, (m) => (m.familyGroupId ? { ...m, familyGroupId: plan.groupIdMap.get(m.familyGroupId) ?? m.familyGroupId } : m))
    : [[...current.members], 0];
  const [offeringTypes, updatedTypes] = overwrite.types ? replace(current.offeringTypes, backup.offeringTypes, plan.typeIdMap, (t) => t) : [[...current.offeringTypes], 0];
  const preferred = new Set(overwrite.members ? backup.members.map((m) => plan.memberIdMap.get(m.id) ?? m.id) : current.members.map((m) => m.id));
  return { members: oneHeadPerGroup([...members, ...plan.addMembers], preferred), offeringTypes: [...offeringTypes, ...plan.addTypes], updatedMembers, updatedTypes };
}
