import { describe, expect, it } from 'vitest';
import type { Donation, Member, OfferingType } from '../../contexts/types';
import { bulkReceiptPaths, bulkReceiptTag, bulkReceiptTargets, bulkReceiptTopFolder, EMPTY_CHURCH_INFO, formatRegistrationNo, isValidRegistrationNo, missingChurchFields, receiptBlockReason, receiptLines, receiptPeriod, receiptTotals } from './receipt';
import { sealFileError } from './sealImage';

const d = (memberId: string | null, name: string, offeringTypeId: string, amount: number) => ({ memberId, donorDisplayName: name, offeringTypeId, amount }) as Donation;

describe('기부금영수증 계산', () => {
  const list = [d('a', '김철수', 'tithe', 100_000), d('b', '이영희', 'tithe', 50_000), d('a', '김철수', 'bazaar', 30_000), d('a', '김철수', 'thanks', 20_000)];

  it('제외한 종류를 빼고 합계·성도별 소계를 낸다(금액 큰 순)', () => {
    const r = receiptTotals(list, new Set(['bazaar']));
    expect(r.total).toBe(170_000);
    expect(r.byMember).toEqual([
      { memberId: 'a', name: '김철수', amount: 120_000 },
      { memberId: 'b', name: '이영희', amount: 50_000 },
    ]);
  });

  it('모두 제외하거나 내역이 없으면 0원', () => {
    expect(receiptTotals(list, new Set(['tithe', 'bazaar', 'thanks']))).toEqual({ total: 0, byMember: [] });
    expect(receiptTotals([], new Set())).toEqual({ total: 0, byMember: [] });
  });

  it('기부내용은 포함한 헌금 종류마다 한 줄(순서 유지, 0원 제외)', () => {
    const byType = [
      { id: 'tithe', name: '십일조', count: 10, amount: 3_513_000 },
      { id: 'sunday', name: '주일헌금', count: 50, amount: 108_000 },
      { id: 'bazaar', name: '바자회', count: 1, amount: 30_000 },
      { id: 'zero', name: '빈종류', count: 0, amount: 0 },
    ];
    expect(receiptLines(byType, new Set(['bazaar']))).toEqual([
      { name: '십일조', count: 10, amount: 3_513_000 },
      { name: '주일헌금', count: 50, amount: 108_000 },
    ]);
  });

  it('줄이 넘치면 마지막 줄을 기타로 묶어 합계를 지킨다', () => {
    const byType = Array.from({ length: 5 }, (_, i) => ({ id: `t${i}`, name: `종류${i}`, count: i + 1, amount: (i + 1) * 1000 }));
    const lines = receiptLines(byType, new Set(), 3);
    expect(lines).toEqual([
      { name: '종류0', count: 1, amount: 1000 },
      { name: '종류1', count: 2, amount: 2000 },
      { name: '기타(종류2 외 2종)', count: 12, amount: 12_000 },
    ]);
    expect(lines.reduce((s, l) => s + l.amount, 0)).toBe(15_000);
    expect(receiptLines(byType, new Set(), 5)).toHaveLength(5); // 딱 맞으면 묶지 않음
  });

  it('연월일은 연도 전체', () => {
    expect(receiptPeriod('2026')).toBe('2026.01.01 ~ 2026.12.31');
  });

  it('빠진 교회 정보를 알려 준다(공백만 있어도 빠진 것)', () => {
    expect(missingChurchFields(undefined)).toHaveLength(7);
    expect(missingChurchFields({ ...EMPTY_CHURCH_INFO, name: '  ', address: '서울' })).toEqual(['단체명', '사업자등록번호(고유번호)', '담임목사 성명', '교회 직인', '담임목사 도장']);
    expect(missingChurchFields({ name: 'a', address: 'b', registrationNo: 'c', legalBasis: 'd', pastorName: 'e', sealImage: 'x', pastorSealImage: 'y' })).toEqual([]);
  });

  it('발급을 막는 경우', () => {
    const ok = { loading: false, failed: false, family: false, currentBasis: true, donorName: '김철수', total: 1000, confirmed: false };
    expect(receiptBlockReason(ok)).toBeNull();
    expect(receiptBlockReason({ ...ok, loading: true })).toMatch('불러오는 중');
    expect(receiptBlockReason({ ...ok, loading: true, failed: true })).toMatch('읽지 못했');
    expect(receiptBlockReason({ ...ok, total: 0 })).toMatch('0원');
    // 개인 기준은 납부 당시 기준·확인 체크와 무관
    expect(receiptBlockReason({ ...ok, currentBasis: false })).toBeNull();
    const fam = { ...ok, family: true };
    expect(receiptBlockReason({ ...fam, currentBasis: false, confirmed: true })).toMatch('현재 묶음');
    expect(receiptBlockReason({ ...fam, donorName: '', confirmed: true })).toMatch('대표자가 없어');
    expect(receiptBlockReason(fam)).toMatch('확인란');
    expect(receiptBlockReason({ ...fam, confirmed: true })).toBeNull();
  });

  it('고유번호는 숫자 10자리까지 000-00-00000으로 맞춘다', () => {
    expect(formatRegistrationNo('1248100998')).toBe('124-81-00998');
    expect(formatRegistrationNo('124 81 00998 7')).toBe('124-81-00998');
    expect(formatRegistrationNo('1248')).toBe('124-8');
    expect(formatRegistrationNo('12')).toBe('12');
    expect(formatRegistrationNo('１２４－８１－００９９８')).toBe('124-81-00998');
    expect(formatRegistrationNo('abc')).toBe('');
  });

  it('고유번호 검증 숫자를 확인한다', () => {
    expect(isValidRegistrationNo('124-81-00998')).toBe(true);
    expect(isValidRegistrationNo('124-81-00997')).toBe(false); // 마지막 자리 틀림
    expect(isValidRegistrationNo('214-81-00998')).toBe(false); // 앞자리 뒤바뀜
    expect(isValidRegistrationNo('124-81-0099')).toBe(false); // 9자리
  });

  it('도장 파일은 PNG·JPG, 5MB 이하만', () => {
    expect(sealFileError({ type: 'image/png', size: 1000 })).toBeNull();
    expect(sealFileError({ type: 'image/jpeg', size: 5 * 1024 * 1024 })).toBeNull();
    expect(sealFileError({ type: 'image/gif', size: 1000 })).toMatch('PNG');
    expect(sealFileError({ type: 'image/png', size: 5 * 1024 * 1024 + 1 })).toMatch('5MB');
  });
});

describe('기부금영수증 일괄 발급', () => {
  const m = (id: string, name: string, phoneLast4?: string, extra: Partial<Member> = {}) => ({ id, name, position: '', phoneLast4, isFamilyHead: false, isActive: true, createdAt: '', updatedAt: '', ...extra }) as Member;
  const members = [
    m('a', '김철수', '1234', { familyGroupId: 'a', isFamilyHead: true }),
    m('b', '이영희', '5678', { familyGroupId: 'a' }),
    m('c', '박민수', undefined, { isActive: false }),
    m('d', '김철수', undefined),
    m('e', '최고아', '1111', { familyGroupId: 'g' }), // 대표자 없는 묶음
  ];
  const byId = new Map(members.map((x) => [x.id, x]));
  const types = new Map([
    ['tithe', { id: 'tithe', name: '십일조', sortOrder: 1 } as OfferingType],
    ['thanks', { id: 'thanks', name: '감사', sortOrder: 2 } as OfferingType],
  ]);
  const list = [d('a', '김철수', 'thanks', 10), d('a', '김철수', 'tithe', 100), d('b', '이영희', 'tithe', 50), d('c', '박민수', 'tithe', 30), d('d', '김철수', 'tithe', 20), d(null, '무명#1', 'tithe', 999), d('e', '최고아', 'tithe', 5)];

  it('개인 기준: 무명 제외, 비활성 포함, 이름 → 뒷4자리 있는 사람 먼저', () => {
    const t = bulkReceiptTargets(list, members, byId, types, 'PERSON');
    expect(t.map((x) => [x.key, x.donorName, x.phoneLast4])).toEqual([
      ['a', '김철수', '1234'],
      ['d', '김철수', ''],
      ['c', '박민수', ''],
      ['b', '이영희', '5678'],
      ['e', '최고아', '1111'],
    ]);
    expect(t[0].byType).toEqual([
      { id: 'tithe', name: '십일조', amount: 100, count: 1 },
      { id: 'thanks', name: '감사', amount: 10, count: 1 },
    ]);
  });

  it('대표자 합산: 현재 묶음으로 합치고 대표자 명의, 묶음 없으면 본인, 대표자 없으면 빈 명의', () => {
    const t = bulkReceiptTargets(list, members, byId, types, 'FAMILY');
    const a = t.find((x) => x.key === 'a')!;
    expect([a.donorName, a.phoneLast4, a.donations.length]).toEqual(['김철수', '1234', 3]);
    expect(t.find((x) => x.key === 'solo:d')?.donorName).toBe('김철수');
    expect(t.find((x) => x.key === 'g')?.donorName).toBe('');
    expect(t).toHaveLength(4);
  });

  it('이름·뒷4자리가 같으면 성도 id 순서(헌금 입력 순서가 바뀌어도 _2 폴더가 그대로)', () => {
    const twins = [m('z', '강소영'), m('y', '강소영')];
    const tb = new Map(twins.map((x) => [x.id, x]));
    const order = (ds: Donation[]) => bulkReceiptTargets(ds, twins, tb, types, 'PERSON').map((x) => x.key);
    expect(order([d('z', '강소영', 'tithe', 1), d('y', '강소영', 'tithe', 1)])).toEqual(['y', 'z']);
    expect(order([d('y', '강소영', 'tithe', 1), d('z', '강소영', 'tithe', 1)])).toEqual(['y', 'z']);
  });

  it('목록 구별 표시: 뒷4자리 · 직분, 동명이인인데 뒷4자리가 없으면 등록일', () => {
    const dupNames = new Set(['강소영']);
    expect(bulkReceiptTag(m('a', '홍길동', '1234', { position: '집사' }), dupNames)).toBe('1234 · 집사');
    expect(bulkReceiptTag(m('b', '강소영', undefined, { registeredAt: '2024-03-01' }), dupNames)).toBe('등록 2024-03-01');
    expect(bulkReceiptTag(m('c', '홍길동'), dupNames)).toBe('');
    expect(bulkReceiptTag(undefined, dupNames)).toBe('');
  });

  it('저장 위치: 이름_뒷4자리 폴더, 공백은 _, 겹치면 _2, 시연용 표시', () => {
    expect(bulkReceiptTopFolder('2026', false)).toBe('2026_기부금_영수증');
    expect(bulkReceiptTopFolder('2026', true)).toBe('시연용_2026_기부금_영수증');
    const p = bulkReceiptPaths(
      [
        { donorName: '홍길동', phoneLast4: '1234' },
        { donorName: '김영희', phoneLast4: '' },
        { donorName: '김영희', phoneLast4: '' },
        { donorName: '방문자 홍 길동.', phoneLast4: '' },
        { donorName: 'a/b:c', phoneLast4: '9999' },
      ],
      '2026',
      false,
    );
    expect(p).toEqual([
      { folder: '홍길동_1234', file: '기부금영수증_2026_1234_홍길동.pdf' },
      { folder: '김영희', file: '기부금영수증_2026_김영희.pdf' },
      { folder: '김영희_2', file: '기부금영수증_2026_김영희.pdf' },
      { folder: '방문자_홍_길동', file: '기부금영수증_2026_방문자 홍 길동.pdf' },
      { folder: 'a_b_c_9999', file: '기부금영수증_2026_9999_a_b_c.pdf' },
    ]);
    // Windows 장치 이름(CON·NUL·COM1 …)은 폴더로 만들 수 없어 뒤에 _를 붙임(Connie처럼 앞부분만 같으면 그대로)
    expect(bulkReceiptPaths(['Con', 'nul', 'COM1', 'Connie'].map((donorName) => ({ donorName, phoneLast4: '' })), '2026', false).map((p) => p.folder)).toEqual(['Con_', 'nul_', 'COM1_', 'Connie']);
    expect(bulkReceiptPaths([{ donorName: '홍길동', phoneLast4: '1234' }], '2026', true)[0].file).toBe('시연용_기부금영수증_2026_1234_홍길동.pdf');
  });

  it('뒷자리 없는 동명이인은 등록일 폴더: 앞사람이 빠져도 같은 폴더, 같은 날 등록이면 _2', () => {
    const a = { donorName: '김영희', phoneLast4: '', registered: '2024-03-01' };
    const b = { donorName: '김영희', phoneLast4: '', registered: '2025-05-05' };
    expect(bulkReceiptPaths([a, b], '2026', false).map((p) => p.folder)).toEqual(['김영희_2024-03-01', '김영희_2025-05-05']);
    expect(bulkReceiptPaths([b], '2026', false)[0].folder).toBe('김영희_2025-05-05');
    expect(bulkReceiptPaths([a, { ...b, registered: '2024-03-01' }], '2026', false).map((p) => p.folder)).toEqual(['김영희_2024-03-01', '김영희_2024-03-01_2']);
  });
});
