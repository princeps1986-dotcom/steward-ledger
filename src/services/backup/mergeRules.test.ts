import 'fake-indexeddb/auto';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AuditLog, BackupPayload, Donation, Member, OfferingType } from '../../contexts/types';
import { KEYS, getItem, transact } from '../storage/storageService';
import { planFor } from './streamRestore';
import { payloadNow, restorePayload } from './testPayload';
import { applyMemberSave } from '../domain/memberRules';
import { planMerge, remapAudits, remapDonations, restoredLists } from './mergeRules';

const m = (id: string, name: string, phoneLast4?: string, extra: Partial<Member> = {}): Member =>
  ({ id, name, position: '', phoneLast4, isFamilyHead: true, isActive: true, createdAt: '', updatedAt: '', ...extra }) as Member;
const t = (id: string, name: string): OfferingType => ({ id, name, displayArea: 'PRIMARY', quickAmounts: [], sortOrder: 1, isActive: true });
const d = (id: string, date: string, memberId: string | null, typeId: string): Donation =>
  ({ id, date, memberId, donorDisplayName: 'x', offeringTypeId: typeId, amount: 1000, createdAt: '' }) as Donation;

describe('planMerge (다른 PC 백업 합치기 규칙)', () => {
  const cur = { members: [m('c1', '김영수', '1234'), m('c2', '이철수')], offeringTypes: [t('ct1', '십일조')] };

  it('같은 이름의 헌금 종류는 현재 종류에 연결하고 없는 종류만 추가한다', () => {
    const p = planMerge(cur, { members: [], offeringTypes: [t('b1', '십일조'), t('b2', '감사')] });
    expect(p.typeIdMap.get('b1')).toBe('ct1');
    expect(p.addTypes.map((x) => x.id)).toEqual(['b2']);
  });

  it('id가 같으면 같은 항목이라 아무것도 하지 않는다', () => {
    const p = planMerge(cur, { members: [m('c1', '김영수', '1234')], offeringTypes: [t('ct1', '십일조')] });
    expect(p.memberIdMap.size + p.typeIdMap.size + p.addMembers.length + p.addTypes.length).toBe(0);
  });

  it('이름 + 연락처 뒷4자리가 같으면 같은 성도로 연결한다', () => {
    const p = planMerge(cur, { members: [m('b1', '김영수', '1234')], offeringTypes: [] });
    expect(p.memberIdMap.get('b1')).toBe('c1');
    expect(p.addMembers).toHaveLength(0);
  });

  it('띄어쓰기만 다른 이름은 같은 성도·종류로 연결한다(불러오기와 같은 규칙)', () => {
    const p = planMerge(cur, { members: [m('b1', '김 영수', '1234')], offeringTypes: [t('b2', '십 일조')] });
    expect(p.memberIdMap.get('b1')).toBe('c1');
    expect(p.typeIdMap.get('b2')).toBe('ct1');
    expect(p.addMembers.length + p.addTypes.length).toBe(0);
  });

  it('이름만 같고 연락처가 다르거나 없으면 새 성도로 추가하고 동명이인으로 센다', () => {
    const p = planMerge(cur, { members: [m('b1', '김영수', '9999'), m('b2', '이철수'), m('b3', '박민수')], offeringTypes: [] });
    expect(p.addMembers.map((x) => x.id)).toEqual(['b1', 'b2', 'b3']);
    expect(p.sameNameAdded).toBe(2);
  });

  it('새로 추가되는 성도의 합산 묶음이 연결된 성도를 가리키면 현재 id로 바꾼다', () => {
    const p = planMerge(cur, { members: [m('b1', '김영수', '1234'), m('b2', '김영희', undefined, { isFamilyHead: false, familyGroupId: 'b1' })], offeringTypes: [] });
    expect(p.addMembers).toHaveLength(1);
    expect(p.addMembers[0].familyGroupId).toBe('c1');
  });

  it('연결된 성도가 이 PC에서 다른 묶음 번호(대표자를 바꾼 묶음)에 있으면 그 번호를 쓴다', () => {
    const here = { members: [m('c0', '김부친', undefined, { familyGroupId: 'c0' }), m('c1', '김영수', '1234', { isFamilyHead: true, familyGroupId: 'c0' })], offeringTypes: [] };
    const p = planMerge(here, { members: [m('b1', '김영수', '1234', { isFamilyHead: true, familyGroupId: 'b1' }), m('b2', '김영희', undefined, { familyGroupId: 'b1' })], offeringTypes: [] });
    expect(p.addMembers.map((x) => [x.id, x.familyGroupId])).toEqual([['b2', 'c0']]);
  });

  it('최초 대표자가 나간 묶음은 백업의 지금 대표자가 속한 묶음으로 연결한다', () => {
    const here = { members: [m('c1', '아버지', '1111', { familyGroupId: 'c1' }), m('c2', '아들', '2222', { familyGroupId: 'c2' })], offeringTypes: [] };
    const backup = [m('b1', '아버지', '1111', { familyGroupId: 'n1' }), m('b2', '아들', '2222', { familyGroupId: 'b1' }), m('b3', '며느리', undefined, { isFamilyHead: false, familyGroupId: 'b1' })];
    const p = planMerge(here, { members: backup, offeringTypes: [] });
    expect(p.addMembers.map((x) => [x.id, x.familyGroupId])).toEqual([['b3', 'c2']]);
    expect(p.groupIdMap.get('n1')).toBe('c1');
  });
});

describe('remap', () => {
  const plan = planMerge(
    { members: [m('c1', '김영수', '1234')], offeringTypes: [t('ct1', '십일조')] },
    { members: [m('b1', '김영수', '1234')], offeringTypes: [t('bt1', '십일조')] },
  );

  it('헌금의 성도·종류·묶음 스냅샷 id를 현재 id로 바꾼다', () => {
    const list = [{ ...d('1', '2025-01-05', 'b1', 'bt1'), familyGroupIdSnapshot: 'b1' }, d('2', '2025-01-05', null, 'bt1')];
    const out = remapDonations(list, plan);
    expect(out[0]).toMatchObject({ memberId: 'c1', offeringTypeId: 'ct1', familyGroupIdSnapshot: 'c1' });
    expect(out[1]).toMatchObject({ memberId: null, offeringTypeId: 'ct1' });
  });

  it('연결된 성도가 다른 묶음 번호(대표자를 바꾼 묶음)에 있으면 헌금의 묶음 스냅샷도 그 번호를 쓴다', () => {
    const here = { members: [m('c0', '김부친', undefined, { familyGroupId: 'c0' }), m('c1', '김영수', '1234', { familyGroupId: 'c0' })], offeringTypes: [] };
    const p = planMerge(here, { members: [m('b1', '김영수', '1234', { familyGroupId: 'b1' })], offeringTypes: [] });
    const out = remapDonations([{ ...d('1', '2025-01-05', 'b1', 'x'), familyGroupIdSnapshot: 'b1' }], p);
    expect(out[0]).toMatchObject({ memberId: 'c1', familyGroupIdSnapshot: 'c0' });
  });

  it('수정/삭제 이력의 이전·이후 스냅샷도 바꾼다', () => {
    const a: AuditLog = { id: 'a', targetId: '1', action: 'UPDATE', beforeSnapshot: d('1', '2025-01-05', 'b1', 'bt1'), afterSnapshot: null, reason: 'r', timestamp: '' };
    expect(remapAudits([a], plan)[0]).toMatchObject({ beforeSnapshot: { memberId: 'c1', offeringTypeId: 'ct1' } });
  });

  it('기간 삭제 요약의 종류별 합계도 이 PC의 종류 id로 바꾼다', () => {
    const a: AuditLog = { id: 'p', action: 'PERIOD_DELETE', from: '2025-01', to: '2025-02', count: 2, amount: 3000, byType: [{ offeringTypeId: 'bt1', count: 2, amount: 3000 }], reason: 'r', timestamp: '' };
    expect(remapAudits([a], plan)[0]).toMatchObject({ byType: [{ offeringTypeId: 'ct1', count: 2, amount: 3000 }] });
  });

  it('대응이 없으면 같은 배열을 그대로 돌려준다', () => {
    const empty = planMerge({ members: [], offeringTypes: [] }, { members: [], offeringTypes: [] });
    const list = [d('1', '2025-01-05', 'x', 'y')];
    expect(remapDonations(list, empty)).toBe(list);
  });
});

describe('예전 형식 연도별 복원 — 다른 PC 백업', () => {
  beforeAll(() => {
    (globalThis as unknown as { window?: unknown }).window ??= globalThis;
  });

  it('같은 성도·종류는 중복 없이 현재 id로 연결하고 동명이인은 새로 추가한다', async () => {
    await transact(async () => ({
      writes: [
        { key: KEYS.members, value: [m('c1', '김영수', '1234')] },
        { key: KEYS.offeringTypes, value: [t('ct1', '십일조')] },
      ],
      result: 0,
    }));
    const backup: BackupPayload = {
      members: [m('b1', '김영수', '1234'), m('b2', '김영수', '7777')],
      offeringTypes: [t('bt1', '십일조'), t('bt2', '선교')],
      donationsByYear: { '2025': [d('d1', '2025-03-02', 'b1', 'bt1'), d('d2', '2025-03-02', 'b2', 'bt2')] },
      auditLogsByYear: {},
    };
    const pre = await planFor(backup);
    expect(pre.memberIdMap.get('b1')).toBe('c1');
    expect(pre.sameNameAdded).toBe(1);
    await restorePayload(backup, ['2025']);
    const after = await payloadNow();
    expect(after.members.map((x) => x.id)).toEqual(['c1', 'b2']);
    expect(after.offeringTypes.map((x) => x.id)).toEqual(['ct1', 'bt2']);
    const byId = Object.fromEntries(after.donationsByYear['2025'].map((x) => [x.id, x]));
    expect(byId.d1).toMatchObject({ memberId: 'c1', offeringTypeId: 'ct1' });
    expect(byId.d2).toMatchObject({ memberId: 'b2', offeringTypeId: 'bt2' });
    expect(await getItem(KEYS.members)).toHaveLength(2);
  });
});

describe('restoredLists (복원 시 덮어쓰기 선택)', () => {
  const cur = { members: [m('c1', '김영수', '1234', { position: '집사' }), m('c2', '이철수')], offeringTypes: [t('ct1', '십일조')] };
  const backup = { members: [m('b1', '김영수', '1234', { position: '권사', familyGroupId: 'b1' }), m('b3', '박민수')], offeringTypes: [{ ...t('ct1', '십일조'), isActive: false }] };
  const plan = planMerge(cur, backup);

  it('고르지 않으면 현재 항목은 그대로 두고 백업에만 있는 항목만 추가한다', () => {
    const r = restoredLists(cur, backup, plan);
    expect(r.members.map((x) => [x.id, x.position])).toEqual([['c1', '집사'], ['c2', ''], ['b3', '']]);
    expect(r.offeringTypes[0].isActive).toBe(true);
    expect(r.updatedMembers + r.updatedTypes).toBe(0);
  });

  it('덮어쓰기를 고르면 같은 항목을 백업 내용으로 바꾸되 현재 id를 유지하고, 백업에 없는 항목은 남긴다', () => {
    const r = restoredLists(cur, backup, plan, { members: true, types: true });
    expect(r.members.map((x) => [x.id, x.position, x.familyGroupId])).toEqual([['c1', '권사', 'c1'], ['c2', '', undefined], ['b3', '', undefined]]);
    expect(r.offeringTypes).toEqual([{ ...t('ct1', '십일조'), isActive: false }]);
    expect([r.updatedMembers, r.updatedTypes]).toEqual([1, 1]);
  });

  it('덮어쓴 성도의 묶음은 이 PC에서 그 묶음이 쓰는 번호로 맞춘다(대표자를 바꾼 경우)', () => {
    // 이 PC: 대표자를 c0 → c1로 바꿔 묶음 번호는 예전 대표자 id(c0)로 남음
    const here = { members: [m('c0', '김부친', undefined, { isFamilyHead: false, familyGroupId: 'c0' }), m('c1', '김영수', '1234', { familyGroupId: 'c0' }), m('c2', '김영희', '5678', { isFamilyHead: false, familyGroupId: 'c0' })], offeringTypes: [] };
    const bk = { members: [m('b1', '김영수', '1234', { familyGroupId: 'b1' }), m('b2', '김영희', '5678', { isFamilyHead: false, familyGroupId: 'b1' })], offeringTypes: [] };
    const r = restoredLists(here, bk, planMerge(here, bk), { members: true });
    expect(r.members.map((x) => [x.id, x.familyGroupId])).toEqual([['c0', 'c0'], ['c1', 'c0'], ['c2', 'c0']]);
  });

  it('합친 묶음에 대표자가 둘이면 현재 대표자를, 덮어쓰면 백업의 대표자를 남긴다', () => {
    const father = (head: boolean) => m('a', '아버지', undefined, { isFamilyHead: head, familyGroupId: 'a' });
    const mother = (head: boolean) => m('b', '어머니', undefined, { isFamilyHead: head, familyGroupId: 'a' });
    const heads = (here: Member[], from: Member[], members: boolean) => {
      const [c, b] = [{ members: here, offeringTypes: [] }, { members: from, offeringTypes: [] }];
      return restoredLists(c, b, planMerge(c, b), { members }).members.filter((x) => x.isFamilyHead).map((x) => x.id);
    };
    expect(heads([father(true)], [father(false), mother(true)], false)).toEqual(['a']);
    expect(heads([father(true)], [father(false), mother(true)], true)).toEqual(['b']);
    expect(heads([father(false), mother(true)], [father(true)], true)).toEqual(['a']);
    // 비활성 대표자보다 활성 대표자가 먼저
    expect(heads([{ ...father(true), isActive: false }], [mother(true)], false)).toEqual(['b']);
  });
});

describe('백업에서는 따로, 이 PC에서는 한 묶음인 두 가정(성도 덮어쓰기)', () => {
  const p = (id: string, name: string, phoneLast4: string, isFamilyHead: boolean, familyGroupId?: string): Member => ({ id, name, phoneLast4, position: '', isFamilyHead, familyGroupId, isActive: true, createdAt: 'c', updatedAt: 'u' });
  const current = { members: [p('F', '아버지', '1111', true, 'F'), p('S', '아들', '2222', false, 'F')], offeringTypes: [] };
  const restore = (backup: Member[], members: boolean) => {
    const b = { members: backup, offeringTypes: [] };
    const plan = planMerge(current, b, members);
    return { plan, of: (name: string) => restoredLists(current, b, plan, { members }).members.find((m) => m.name === name)! };
  };
  const wife = p('w', '며느리', '3333', false, 's');

  it('목록 순서와 상관없이 현재 대표자가 묶음을 이어받고, 분가한 가정과 그 헌금은 새 묶음으로 간다', () => {
    const { plan, of } = restore([p('s', '아들', '2222', true, 's'), wife, p('f', '아버지', '1111', true, 'f')], true);
    expect(of('아버지')).toMatchObject({ familyGroupId: 'F', isFamilyHead: true });
    expect(of('아들').isFamilyHead).toBe(true);
    expect(of('아들').familyGroupId).not.toBe('F');
    expect(of('며느리').familyGroupId).toBe(of('아들').familyGroupId);
    const [d] = remapDonations([{ memberId: 's', familyGroupIdSnapshot: 's', offeringTypeId: 't' } as Donation], plan);
    expect(d).toMatchObject({ memberId: 'S', familyGroupIdSnapshot: of('아들').familyGroupId });
  });

  it('아버지의 id가 두 PC에서 같아도 나누고, 덮어쓰지 않으면 이 PC의 묶음을 그대로 쓴다', () => {
    const backup = [p('F', '아버지', '1111', true, 'F'), p('s', '아들', '2222', true, 's'), wife];
    expect(restore(backup, true).of('아들')).toMatchObject({ isFamilyHead: true });
    expect(restore(backup, true).of('아들').familyGroupId).not.toBe('F');
    expect(['아버지', '아들', '며느리'].map((n) => restore(backup, false).of(n).familyGroupId)).toEqual(['F', 'F', 'F']);
  });
});

describe('묶음 번호의 주인이 묶음을 넘기고 나간 경우(백업 합치기)', () => {
  const p = (id: string, name: string, phoneLast4: string | undefined, isFamilyHead: boolean, familyGroupId?: string): Member => m(id, name, phoneLast4, { isFamilyHead, familyGroupId });
  const restore = (here: Member[], from: Member[], members: boolean, snapshot: string) => {
    const [c, b] = [{ members: here, offeringTypes: [] }, { members: from, offeringTypes: [] }];
    const plan = planMerge(c, b, members);
    const list = restoredLists(c, b, plan, { members }).members;
    const [donation] = remapDonations([{ ...d('1', '2025-01-05', 's', 't'), familyGroupIdSnapshot: snapshot }], plan);
    return { of: (name: string) => list.find((x) => x.name === name)!, snapshot: donation.familyGroupIdSnapshot };
  };

  it.each([false, true])('이 PC에서 넘긴 묶음(어머니)에 백업의 아들 가정이 들어가지 않는다(덮어쓰기 %s)', (members) => {
    const here = [p('S', '아들', '2222', false), p('W', '어머니', undefined, true, 'S')];
    const r = restore(here, [p('s', '아들', '2222', true, 's'), p('w', '며느리', '3333', false, 's')], members, 's');
    expect(r.of('어머니')).toMatchObject({ familyGroupId: 'S', isFamilyHead: true });
    expect(r.of('며느리').familyGroupId).not.toBe('S');
    expect(r.snapshot).toBe(r.of('며느리').familyGroupId);
    if (members) expect(r.of('아들')).toMatchObject({ familyGroupId: r.snapshot, isFamilyHead: true });
  });

  it.each([false, true])('백업에서 아들이 넘긴 묶음(박집사)은 이 PC의 아들이 속한 묶음과 합쳐지지 않는다(덮어쓰기 %s)', (members) => {
    const here = [p('F', '아버지', '1111', true, 'F'), p('S', '아들', '2222', false, 'F')];
    const r = restore(here, [p('s', '아들', '2222', false), p('x', '박집사', '4444', true, 's'), p('y', '박집사아내', '5555', false, 's')], members, 's');
    expect(r.of('아버지')).toMatchObject({ familyGroupId: 'F', isFamilyHead: true });
    expect(r.of('박집사')).toMatchObject({ familyGroupId: 's', isFamilyHead: true });
    expect([r.of('박집사아내').familyGroupId, r.snapshot]).toEqual(['s', 's']);
  });
});

describe('백업 합치기: 가정이 섞이지 않는다', () => {
  it('같은 백업을 해마다 나눠 복원해도 헌금의 묶음이 성도의 묶음과 같다', () => {
    const backup = { members: [m('f', '아버지', '1111', { familyGroupId: 'f' }), m('w', '어머니', undefined, { isFamilyHead: false, familyGroupId: 'f' })], offeringTypes: [] };
    let current = { members: [m('F', '아버지', '1111', { isFamilyHead: false })], offeringTypes: [] };
    for (const date of ['2024-01-07', '2025-01-05']) {
      const plan = planMerge(current, backup);
      const [donation] = remapDonations([{ ...d('1', date, 'w', 't'), familyGroupIdSnapshot: 'f' }], plan);
      current = { members: restoredLists(current, backup, plan).members, offeringTypes: [] };
      expect(donation.familyGroupIdSnapshot).toBe(current.members.find((x) => x.id === 'w')!.familyGroupId);
    }
  });

  // 성도 저장 규칙만으로 만든 여러 가족 구성(씨앗 고정이라 늘 같은 값). shared면 일부 성도의 id가 두 PC에서 같음(전에 백업을 합친 PC)
  let seed = 1;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const any = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)];
  const ledger = (prefix: string, shared: boolean): Member[] => {
    let list = [0, 1, 2, 3, 4].map((i) => m(`${shared && rnd() < 0.3 ? 'same' : prefix}${i}`, `사람${i}`, i === 3 ? undefined : `100${i}`, { isFamilyHead: false }));
    for (let k = 0; k < 10; k++) {
      const x = any(list);
      const heads = list.filter((o) => o.isFamilyHead && o.id !== x.id);
      const isFamilyHead = rnd() < 0.45;
      const r = applyMemberSave(list, { name: x.name, position: '', phoneLast4: x.phoneLast4 ?? '', isFamilyHead, headMemberId: !isFamilyHead && heads.length && rnd() < 0.7 ? any(heads).id : '', registeredAt: '' }, x.id);
      if (r.ok) list = r.members;
    }
    return list;
  };

  it.each([false, true])('여러 가족 구성에서 규칙이 지켜진다(덮어쓰기 %s)', (members) => {
    for (let n = 0; n < 2000; n++) {
      const [here, from] = [ledger('c', n % 2 === 0), ledger('b', n % 2 === 0)];
      const b = { members: from, offeringTypes: [] };
      const apply = (list: Member[]) => {
        const plan = planMerge({ members: list, offeringTypes: [] }, b, members);
        return { plan, list: restoredLists({ members: list, offeringTypes: [] }, b, plan, { members }).members };
      };
      const first = apply(here);
      const why = JSON.stringify({ here, from, result: first.list });
      const groupOf = (x: Member) => first.list.find((o) => o.id === (first.plan.memberIdMap.get(x.id) ?? x.id))!.familyGroupId;
      const heads = first.list.filter((x) => x.isFamilyHead).map((x) => x.familyGroupId);
      expect(new Set(heads).size, `대표자가 둘 ${why}`).toBe(heads.length);
      // 백업에서 한 가정이면 한 묶음, 다른 가정이면 다른 묶음(덮어쓰지 않으면 새로 추가한 성도끼리만)
      const placed = from.filter((x) => x.familyGroupId && (members || first.plan.addMembers.some((a) => a.id === x.id)));
      for (const x of placed) for (const y of placed) expect(groupOf(x) === groupOf(y), `가정이 섞임·나뉨 ${why}`).toBe(x.familyGroupId === y.familyGroupId);
      if (!members) expect(first.list.slice(0, here.length).map((x) => x.familyGroupId), `현재 성도의 묶음이 바뀜 ${why}`).toEqual(here.map((x) => x.familyGroupId));
      // 같은 백업으로 다른 해를 이어서 복원해도 명단과 묶음 대응이 그대로
      const second = apply(first.list);
      expect(second.list, `두 번째 복원에서 달라짐 ${why}`).toEqual(first.list);
      for (const x of placed) expect(second.plan.groupIdMap.get(x.familyGroupId!) ?? x.familyGroupId, `두 번째 복원의 헌금 묶음 ${why}`).toBe(groupOf(x));
    }
  });
});
