import { describe, expect, it } from 'vitest';
import type { Member } from '../../contexts/types';
import { planMerge, restoredLists } from '../backup/mergeRules';
import { applyMemberSave, canDeactivate, currentHeadOf, EMPTY_MEMBER_DRAFT, linkedHeadIdOf, phoneLast4Of, type MemberDraft } from './memberRules';

const m = (id: string, isActive: boolean, isFamilyHead = false, familyGroupId = 'g'): Member => ({ id, name: id, position: '', isFamilyHead, familyGroupId, isActive, createdAt: '', updatedAt: '' });
const save = (list: Member[], draft: Partial<MemberDraft>, id?: string) => applyMemberSave(list, { ...EMPTY_MEMBER_DRAFT, ...draft }, id);

describe('묶음의 현재 대표자', () => {
  it('활성 대표자가 먼저이고, 활성 구성원이 있는데 활성 대표자가 없으면 대신 고르지 않으며, 모두 비활성이면 비활성 대표자다', () => {
    expect(currentHeadOf([m('a', false, true), m('b', true, true)], 'g')?.id).toBe('b');
    expect(currentHeadOf([m('a', false, true), m('b', true)], 'g')).toBeUndefined();
    expect(currentHeadOf([m('a', false, true), m('b', false)], 'g')?.id).toBe('a');
    // 번호 주인(최초 대표자)이 다른 묶음으로 떠났으면 그 사람 명의를 쓰지 않습니다.
    expect(currentHeadOf([m('g', true, true, 'other'), m('b', true)], 'g')).toBeUndefined();
  });

  it('대표자 없는 묶음의 성도가 이름만 고치면 묶음이 그대로이고, 대표자로 지정하면 대표자가 된다', () => {
    const list = [m('a', false, true), m('b', true)];
    const named = save(list, { name: '새이름', headMemberId: linkedHeadIdOf(list, list[1]) }, 'b');
    expect(named.ok && named.saved.familyGroupId).toBe('g');
    const head = save(list, { name: 'b', isFamilyHead: true }, 'b');
    expect(head.ok && currentHeadOf(head.members, 'g')?.id).toBe('b');
  });
});

describe('이름과 연락처가 같은 성도', () => {
  const p = (id: string, name: string, phoneLast4?: string, isActive = true): Member => ({ ...m(id, isActive), name, phoneLast4, familyGroupId: undefined });

  it('등록과 수정을 막고, 연락처가 다르거나 없으면 동명이인으로 받는다', () => {
    const list = [p('a', '김철수', '1234'), p('b', '이영희', '5678', false), p('c', '김철수', '9999')];
    expect(save(list, { name: '김 철수', phoneLast4: '1234' })).toMatchObject({ ok: false, error: expect.stringContaining('이미 있습니다') });
    expect(save(list, { name: '이영희', phoneLast4: '5678' })).toMatchObject({ ok: false, error: expect.stringContaining('[복구]') });
    expect(save(list, { name: '김철수', phoneLast4: '1234' }, 'c').ok).toBe(false);
    expect(save(list, { name: '김철수', phoneLast4: '4321' }).ok).toBe(true);
    expect(save(list, { name: '김철수' }).ok).toBe(true);
  });

  it('이미 겹쳐 있던 성도도 직분은 고칠 수 있고 연락처를 바꿔 풀 수 있다', () => {
    const list = [p('a', '김철수', '1234'), p('b', '김철수', '1234')];
    expect(save(list, { name: '김철수', phoneLast4: '1234', position: '집사' }, 'b').ok).toBe(true);
    expect(save(list, { name: '김철수', phoneLast4: '1235' }, 'b').ok).toBe(true);
  });

  it('전화번호 전체를 붙여넣으면 마지막 4자리를 쓴다', () => {
    expect(['010-1234-5678', '1234-5678', '０１０１２３４５６７８', '5678', '56789', '56'].map(phoneLast4Of)).toEqual(['5678', '5678', '5678', '5678', '5678', '56']);
  });
});

// 성도 명단을 바꾸는 기능을 새로 만들면 여기에 그 동작을 더합니다. 어떤 순서로 섞어도 틀린 명의가 나오면 안 됩니다.
describe('등록·수정·비활성화·복구·복원을 무작위로 섞어도', () => {
  it('틀린 명의가 나오지 않고, 이름만 고치면 묶음이 그대로이며, 대표자를 지정하면 늘 풀린다', () => {
    let seed = 11; // 늘 같은 순서로 시험하려고 정해진 수열을 씁니다.
    const rnd = (n: number) => Math.floor(((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * n);
    let headless = 0;
    for (let t = 0; t < 300; t++) {
      let list: Member[] = [];
      const backups: Member[][] = [];
      const put = (r: ReturnType<typeof save>) => void (r.ok && (list = r.members));
      for (let s = 0; s < 30; s++) {
        const act = rnd(10);
        const x = list[rnd(list.length)];
        const heads = list.filter((h) => h.isActive && h.isFamilyHead && h !== x);
        const isFamilyHead = rnd(2) === 0;
        const headMemberId = !isFamilyHead && heads.length && rnd(2) ? heads[rnd(heads.length)].id : '';
        if (!x || act < 3) put(save(list, { name: `p${s}`, isFamilyHead, headMemberId }));
        else if (act < 6) {
          if (!x.isActive || !canDeactivate(list, x)) list = list.map((o) => (o === x ? { ...o, isActive: !o.isActive } : o));
        } else if (act < 9) put(save(list, { name: x.name, isFamilyHead, headMemberId }, x.id));
        else if (backups.length) {
          const backup = { members: backups[rnd(backups.length)], offeringTypes: [] };
          const current = { members: list, offeringTypes: [] };
          const members = rnd(2) === 0;
          list = restoredLists(current, backup, planMerge(current, backup, members), { members }).members;
        }
        if (rnd(4) === 0) backups.push(list);

        for (const g of new Set(list.flatMap((o) => o.familyGroupId ?? []))) {
          const active = list.find((o) => o.familyGroupId === g && o.isActive);
          const head = currentHeadOf(list, g);
          if (head) expect([head.familyGroupId, head.isFamilyHead, head.isActive]).toEqual([g, true, !!active]);
          else if (active) {
            headless++;
            const r = save(list, { name: active.name, isFamilyHead: true }, active.id);
            expect(r.ok && currentHeadOf(r.members, g)?.id).toBe(active.id);
          }
        }
        for (const o of list) {
          const r = save(list, { name: `${o.name}!`, isFamilyHead: o.isFamilyHead, headMemberId: linkedHeadIdOf(list, o) }, o.id);
          expect(r.ok && r.saved.familyGroupId).toBe(o.familyGroupId);
        }
      }
    }
    expect(headless).toBeGreaterThan(0); // 대표자 없는 묶음이 실제로 만들어져 위 검사가 돌았는지
  });
});
