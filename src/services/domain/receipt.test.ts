import { describe, expect, it } from 'vitest';
import type { Donation } from '../../contexts/types';
import { EMPTY_CHURCH_INFO, formatRegistrationNo, isValidRegistrationNo, missingChurchFields, receiptBlockReason, receiptLines, receiptPeriod, receiptTotals } from './receipt';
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
