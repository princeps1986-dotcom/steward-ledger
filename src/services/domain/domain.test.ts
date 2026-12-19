import { describe, expect, it } from 'vitest';
import type { Donation, DonationDraft, Member } from '../../contexts/types';
import { setCurrentUser } from '../auth/currentUser';
import { amountInputProblem, formatAmountInput, formatNumber, formatWon, onlyDigits, parseAmount } from './amount';
import { compact } from './memberRules';
import { bulkReceiptPaths } from './receipt';
import { buildMonthGrid, monthRangeOf, shiftWeek, weekRangeOf } from './calendar';
import { formatDateTime, isValidDateString, lastSunday, monthsOfPeriod, todayString, withWeekday } from './dates';
import { buildDonation, makeAudit, mergeDonation, validateReason } from './donationOps';
import { familyKeyOf } from './family';
import { applyMemberSave, canDeactivate, EMPTY_MEMBER_DRAFT, registeredDateOf } from './memberRules';
import { matchMember, memberLabel } from './search';
import { filterByDonor } from './donationList';

const member = (p: Partial<Member>): Member => ({
  id: p.id ?? 'm1',
  name: p.name ?? '김철수',
  position: p.position ?? '집사',
  isFamilyHead: false,
  isActive: true,
  createdAt: '',
  updatedAt: '',
  ...p,
});

const draft = (p: Partial<DonationDraft> = {}): DonationDraft => ({
  date: '2026-11-15',
  memberId: 'm1',
  donorDisplayName: '김철수',
  familyGroupIdSnapshot: null,
  offeringTypeId: 't1',
  amount: 10000,
  ...p,
});

describe('amount', () => {
  it('입력 칸은 숫자만 받아 쉼표로 표기하고, 다른 글자는 들어가지 않는다', () => {
    expect(formatAmountInput('1234567')).toBe('1,234,567');
    expect(formatAmountInput('0012')).toBe('12');
    expect(formatAmountInput(' 15,000 ')).toBe('15,000');
    expect(formatAmountInput('')).toBe('');
    for (const v of ['10만', '10ㅁ', '15,000.00', '1.5', '-500', '5000원', '12a3']) {
      expect(formatAmountInput(v)).toBe('');
      expect(formatAmountInput(v, '7,000')).toBe('7,000'); // 있던 금액은 그대로
      expect(amountInputProblem(v)).toContain('숫자만');
    }
    expect(amountInputProblem('15,000')).toBeNull();
    // 엑셀에서 두 칸을 함께 붙여넣어도 한 금액으로 붙지 않음
    for (const v of ['50000 30000', '50000\t30000', '50000\r\n30000', '50000\u00a030000']) expect(formatAmountInput(v)).toBe('');
    expect(formatAmountInput('50000\t\r\n')).toBe('50,000');
    // 한 글자씩 치면 숫자만 들어간다
    const type = (t: string) => [...t].reduce((v, c) => formatAmountInput(v + c, v), '');
    expect(type('3만5000')).toBe('35,000');
    expect(type('10만')).toBe('10');
    expect(type('1234567')).toBe('1,234,567');
  });
  it('parses and validates', () => {
    expect(parseAmount('')).toEqual({ kind: 'empty' });
    expect(parseAmount('0')).toEqual({ kind: 'empty' });
    expect(parseAmount('10,000')).toEqual({ kind: 'ok', value: 10000 });
    expect(parseAmount('-5').kind).toBe('invalid');
    expect(parseAmount('1.5').kind).toBe('invalid');
    expect(parseAmount('abc').kind).toBe('invalid');
    expect(parseAmount('99999999999999999').kind).toBe('invalid');
  });
  it('전각 숫자(한글 입력기 전각 모드)도 지우지 않고 보통 숫자로 받는다', () => {
    expect(formatAmountInput('１０，０００')).toBe('10,000');
    expect(parseAmount('１０，０００')).toEqual({ kind: 'ok', value: 10000 });
    expect(onlyDigits('０１０-１２３４')).toBe('0101234');
  });
  it('파일 불러오기: 만·천·억 단위와 원·₩은 계산해 받고, 알아볼 수 없는 단위 표기는 거절한다', () => {
    expect(parseAmount('10만원')).toEqual({ kind: 'ok', value: 100000 });
    expect(parseAmount('1억 2천만')).toEqual({ kind: 'ok', value: 120000000 });
    expect(parseAmount('3만5천')).toEqual({ kind: 'ok', value: 35000 });
    expect(parseAmount('1.5만')).toEqual({ kind: 'ok', value: 15000 });
    expect(parseAmount('천만 원')).toEqual({ kind: 'ok', value: 10000000 });
    expect(parseAmount('10만500')).toEqual({ kind: 'ok', value: 100500 });
    expect(parseAmount('100,000원')).toEqual({ kind: 'ok', value: 100000 });
    expect(parseAmount('₩ 50,000')).toEqual({ kind: 'ok', value: 50000 });
    expect(parseAmount('5만')).toEqual({ kind: 'ok', value: 50000 });
    expect(parseAmount('약 10만').kind).toBe('invalid');
    expect(parseAmount('2조').kind).toBe('invalid');
    expect(parseAmount('20000억').kind).toBe('invalid'); // 1조 넘음
    expect(parseAmount('1₩000').kind).toBe('invalid'); // 가운데 낀 원화 기호는 잘못 적은 값
  });
  it('보이지 않는 글자(폭 없는 공백 등)가 섞인 이름도 같은 이름으로 본다', () => {
    expect(compact('김철수\u200B')).toBe(compact('김철수'));
    expect(compact('\uFEFF김\u2060철수')).toBe('김철수');
  });
  it('성도별 영수증 폴더 이름이 Windows 장치 이름(CON 등)이면 뒤에 _를 붙인다', () => {
    const [con, com] = bulkReceiptPaths([{ donorName: 'Con', phoneLast4: '' }, { donorName: 'COM1', phoneLast4: '' }], '2026', false);
    expect([con.folder, com.folder]).toEqual(['Con_', 'COM1_']);
  });
});

describe('dates', () => {
  it('returns today on Sunday, previous Sunday otherwise', () => {
    expect(lastSunday(new Date(2026, 10, 15))).toBe('2026-11-15'); // 일요일
    expect(lastSunday(new Date(2026, 10, 16))).toBe('2026-11-15'); // 월요일
    expect(lastSunday(new Date(2026, 0, 3))).toBe('2025-12-28'); // 연도 경계
  });
  it('months of period', () => {
    expect(monthsOfPeriod('QUARTER', 4)).toEqual([10, 11, 12]);
    expect(monthsOfPeriod('MONTH', 3)).toEqual([3]);
    expect(monthsOfPeriod('YEAR', 1)).toHaveLength(12);
  });
  it('없는 날짜(2월 30일·윤년 아닌 2월 29일·13월)는 거절하고 윤년 2월 29일은 받습니다', () => {
    expect(isValidDateString('2024-02-29')).toBe(true);
    for (const s of ['2026-02-29', '2026-02-30', '2026-13-01', '2026-04-31', '2026-1-01']) expect(isValidDateString(s), s).toBe(false);
    expect(() => formatDateTime('2026-02-30T00:00:00Z')).toThrow();
    expect(formatDateTime('2026-10-04T15:30:00.000Z')).toBe('2026-10-05 00:30:00');
  });
  it('주·달 범위는 연도 경계와 윤년을 넘습니다', () => {
    expect(weekRangeOf('2026-01-01')).toEqual({ start: '2025-12-28', end: '2026-01-03' });
    expect(monthRangeOf('2024', 2)).toEqual({ start: '2024-02-01', end: '2024-02-29' });
    expect(shiftWeek('2026-12-27', 1)).toBe('2027-01-03');
    const grid = buildMonthGrid(2026, 3);
    expect([grid[0][0].date, grid[5][6].date]).toEqual(['2026-03-01', '2026-04-11']);
  });
});

describe('search', () => {
  it('name and phone search, no initial-consonant search', () => {
    const m = member({ phoneLast4: '1234' });
    expect(matchMember(m, 'ㄱㅊ')).toBe(false);
    expect(matchMember(m, '철수')).toBe(true);
    expect(matchMember(m, '1234')).toBe(true);
    expect(matchMember(m, 'ㅇㅇ')).toBe(false);
  });

  it('영문 이름은 대소문자·띄어쓰기와 상관없이 찾는다(성도 찾기·내역 거르기)', () => {
    expect(matchMember(member({ name: 'John Smith' }), 'johns')).toBe(true);
    const d = buildDonation({ date: '2026-01-04', memberId: null, donorDisplayName: 'John Smith', familyGroupIdSnapshot: null, offeringTypeId: 't', amount: 1000 });
    expect(filterByDonor([d], 'JOHN smith')).toHaveLength(1);
  });

  it('자모가 풀린 한글(NFD, 맥에서 만든 파일)도 같은 이름으로 찾는다', () => {
    expect(matchMember(member({}), '철수'.normalize('NFD'))).toBe(true);
    expect(matchMember(member({ name: '김철수'.normalize('NFD') }), '철수')).toBe(true);
  });
  it('이름 가운데 띄어쓰기가 있어도 띄어 쓰든 붙여 쓰든 찾는다', () => {
    const m = member({ name: 'John Smith' });
    expect(matchMember(m, 'John Smith')).toBe(true);
    expect(matchMember(m, 'JohnS')).toBe(true);
    expect(matchMember(member({ name: '김 철수' }), '김철')).toBe(true);
  });
  it('label shows only the position and phone that exist, without dashes or empty parentheses', () => {
    expect(memberLabel(member({ phoneLast4: '1234' }))).toBe('김철수 (집사 / 1234)');
    expect(memberLabel(member({}))).toBe('김철수 (집사)');
    expect(memberLabel(member({ position: '', phoneLast4: '1234' }))).toBe('김철수 (1234)');
    expect(memberLabel(member({ position: '' }))).toBe('김철수');
  });
});

describe('donationOps', () => {
  const existing: Donation = buildDonation(draft({ memo: '첫 봉투' }), 'd1', '2026-11-15T00:00:00Z');
  it('merges amount and memo', () => {
    const merged = mergeDonation(existing, draft({ amount: 5000, memo: '생일' }));
    expect(merged.amount).toBe(15000);
    expect(merged.memo).toBe('첫 봉투 / 생일');
    expect(merged.id).toBe('d1');
  });
  it('requires an audit reason', () => {
    expect(() => makeAudit('DELETE', existing, null, '   ')).toThrow();
    expect(makeAudit('DELETE', existing, null, '오기입').reason).toBe('오기입');
  });
  it('records who made the change only when someone is logged in', () => {
    expect(makeAudit('DELETE', existing, null, '오기입')).not.toHaveProperty('actor'); // 브라우저 모드
    setCurrentUser({ email: 'fin@church.org', role: 'finance' });
    try {
      expect(makeAudit('DELETE', existing, null, '오기입').actor).toBe('fin@church.org');
    } finally {
      setCurrentUser(null);
    }
  });
});

describe('validateReason', () => {
  it('requires 4+ Hangul syllables after trimming', () => {
    expect(validateReason('   ')).toContain('필수');
    expect(validateReason(' 오기입 ')).toContain('4글자');
    expect(validateReason('abcd 1234 오기')).toContain('4글자');
    expect(validateReason('  금액 오기입  ')).toBeNull();
  });
});

describe('memberRules', () => {
  it('new head gets own id as group; member links to head group', () => {
    const r1 = applyMemberSave([], { ...EMPTY_MEMBER_DRAFT, name: '김철수', isFamilyHead: true });
    if (!r1.ok) throw new Error(r1.error);
    expect(r1.saved.familyGroupId).toBe(r1.saved.id);
    const r2 = applyMemberSave(r1.members, { ...EMPTY_MEMBER_DRAFT, name: '이영희', headMemberId: r1.saved.id });
    if (!r2.ok) throw new Error(r2.error);
    expect(r2.saved.familyGroupId).toBe(r1.saved.id);
  });

  it('transfers head flag while keeping group id', () => {
    const head = member({ id: 'h', name: '김철수', isFamilyHead: true, familyGroupId: 'h' });
    const wife = member({ id: 'w', name: '이영희', familyGroupId: 'h' });
    const r = applyMemberSave([head, wife], { ...EMPTY_MEMBER_DRAFT, name: '이영희', isFamilyHead: true }, 'w');
    if (!r.ok) throw new Error(r.error);
    const h = r.members.find((m) => m.id === 'h')!;
    const w = r.members.find((m) => m.id === 'w')!;
    expect(w.isFamilyHead).toBe(true);
    expect(w.familyGroupId).toBe('h');
    expect(h.isFamilyHead).toBe(false);
    expect(h.familyGroupId).toBe('h');
  });

  it('blocks removing head flag or deactivating while members remain', () => {
    const head = member({ id: 'h', isFamilyHead: true, familyGroupId: 'h' });
    const wife = member({ id: 'w', name: '이영희', familyGroupId: 'h' });
    const r = applyMemberSave([head, wife], { ...EMPTY_MEMBER_DRAFT, name: '김철수', isFamilyHead: false }, 'h');
    expect(r.ok).toBe(false);
    expect(canDeactivate([head, wife], head)).not.toBeNull();
    expect(canDeactivate([head, wife], wife)).toBeNull();
    // 비활성 구성원만 남아도 해제를 막습니다(대표자 없는 묶음이 생기지 않게).
    const inactive = applyMemberSave([head, { ...wife, isActive: false }], { ...EMPTY_MEMBER_DRAFT, name: '김철수', isFamilyHead: false }, 'h');
    expect(inactive.ok).toBe(false);
    expect(!inactive.ok && inactive.error).toContain('[비활성 성도 포함]');
    expect(!r.ok && r.error).not.toContain('비활성');
  });

  it('copies only the members it changes and never mutates the input', () => {
    const head = member({ id: 'h', name: '김철수', isFamilyHead: true });
    const other = member({ id: 'o', name: '박민수' });
    const input = [head, other];
    const r = applyMemberSave(input, { ...EMPTY_MEMBER_DRAFT, name: '이영희', headMemberId: 'h' });
    if (!r.ok) throw new Error(r.error);
    expect(r.members[1]).toBe(other); // 건드리지 않은 성도는 같은 객체
    expect(r.members[0]).not.toBe(head); // 합산 묶음이 새로 생긴 대표자만 복사
    expect(r.members[0].familyGroupId).toBe('h');
    expect(head.familyGroupId).toBeUndefined(); // 입력 배열의 성도는 그대로
    expect(input).toHaveLength(2);
  });

  it('validates draft fields', () => {
    expect(applyMemberSave([], { ...EMPTY_MEMBER_DRAFT, name: '' }).ok).toBe(false);
    expect(applyMemberSave([], { ...EMPTY_MEMBER_DRAFT, name: 'a', phoneLast4: '12' }).ok).toBe(false);
  });

  it('registeredAt: today on create, editable on edit, fallback for old members', () => {
    const r = applyMemberSave([], { ...EMPTY_MEMBER_DRAFT, name: '김철수' });
    if (!r.ok) throw new Error(r.error);
    expect(r.saved.registeredAt).toBe(todayString());
    const e = applyMemberSave(r.members, { ...EMPTY_MEMBER_DRAFT, name: '김철수', registeredAt: '2020-03-01' }, r.saved.id);
    if (!e.ok) throw new Error(e.error);
    expect(e.saved.registeredAt).toBe('2020-03-01');
    // 빈 값으로 수정하면 기존 등록일을 지우지 않음
    const keep = applyMemberSave(e.members, { ...EMPTY_MEMBER_DRAFT, name: '김철수' }, r.saved.id);
    if (!keep.ok) throw new Error(keep.error);
    expect(keep.saved.registeredAt).toBe('2020-03-01');
    expect(applyMemberSave([], { ...EMPTY_MEMBER_DRAFT, name: 'a', registeredAt: '2025-02-30' }).ok).toBe(false);
    // 등록일이 없는 옛 성도: createdAt(UTC)을 서울 날짜로
    expect(registeredDateOf(member({ createdAt: '2024-12-31T16:00:00.000Z' }))).toBe('2025-01-01');
    expect(registeredDateOf(member({ registeredAt: '2019-05-05' }))).toBe('2019-05-05');
  });
});

describe('비활성 성도의 대표자 지정', () => {
  const m = (id: string, isActive: boolean, isFamilyHead = false) => ({ id, name: id, position: '', isFamilyHead, familyGroupId: 'g', isActive, createdAt: '', updatedAt: '' });
  const makeHead = (list: ReturnType<typeof m>[]) => applyMemberSave(list, { ...EMPTY_MEMBER_DRAFT, name: 'b', isFamilyHead: true }, 'b').ok;

  it('활성 구성원이 있는 묶음이면 막고, 활성 성도이거나 활성 구성원이 없으면 된다', () => {
    expect(makeHead([m('a', true, true), m('b', false)])).toBe(false);
    expect(makeHead([m('a', true, true), m('b', true)])).toBe(true);
    expect(makeHead([m('a', false, true), m('b', false)])).toBe(true);
  });
});

describe('대표자를 넘기고 나온 성도', () => {
  const save = (list: Member[], draft: Partial<typeof EMPTY_MEMBER_DRAFT>, id?: string) => {
    const r = applyMemberSave(list, { ...EMPTY_MEMBER_DRAFT, ...draft }, id);
    if (!r.ok) throw new Error(r.error);
    return r;
  };

  it('다시 대표자가 되면 새 묶음을 받아 예전 묶음과 합쳐지지 않는다', () => {
    const father = save([], { name: '아버지', isFamilyHead: true }).saved;
    const joined = save([father], { name: '아들', headMemberId: father.id });
    const promoted = save(joined.members, { name: '아들', isFamilyHead: true }, joined.saved.id);
    const left = save(promoted.members, { name: '아버지' }, father.id);
    const r = save(left.members, { name: '아버지', isFamilyHead: true }, father.id);
    expect(r.members.find((x) => x.id === joined.saved.id)?.familyGroupId).toBe(father.id);
    expect(r.saved.familyGroupId).toBeTruthy();
    expect(r.saved.familyGroupId).not.toBe(father.id);
  });

  it('이미 대표자가 둘인 묶음은 한 사람의 대표자를 풀 수 있다', () => {
    const two = [
      { id: 'a', name: '아버지', position: '', isFamilyHead: true, familyGroupId: 'a', isActive: true, createdAt: '', updatedAt: '' },
      { id: 'c', name: '아들', position: '', isFamilyHead: true, familyGroupId: 'a', isActive: true, createdAt: '', updatedAt: '' },
    ] as Member[];
    const r = save(two, { name: '아버지' }, 'a');
    expect(r.saved).toMatchObject({ isFamilyHead: false, familyGroupId: undefined });
    // 남은 대표자가 비활성이면 풀지 못함
    expect(applyMemberSave([two[0], { ...two[1], isActive: false }], { ...EMPTY_MEMBER_DRAFT, name: '아버지' }, 'a').ok).toBe(false);
  });
});

describe('family', () => {
  const head = member({ id: 'h', isFamilyHead: true, familyGroupId: 'h' });
  const wife = member({ id: 'w', name: '이영희', familyGroupId: 'h' });
  const byId = new Map([head, wife].map((m) => [m.id, m]));
  it('current vs snapshot basis', () => {
    const d = buildDonation(draft({ memberId: 'w', familyGroupIdSnapshot: null }));
    expect(familyKeyOf(d, 'CURRENT', byId)).toBe('h');
    expect(familyKeyOf(d, 'SNAPSHOT', byId)).toBe('solo:w');
    expect(familyKeyOf({ ...d, memberId: null }, 'CURRENT', byId)).toBeNull();
  });
});

describe('withWeekday', () => {
  it('날짜 뒤에 요일을 붙이고, 날짜가 아니면 그대로 돌려줍니다', () => {
    expect(withWeekday('2026-11-15')).toBe('2026-11-15 (일)');
    expect(withWeekday('2026-11-21')).toBe('2026-11-21 (토)');
    expect(withWeekday('')).toBe('');
    expect(withWeekday('2026-13-40')).toBe('2026-13-40');
  });
});

describe('형식 함수(Intl 객체 재사용)', () => {
  it('formatDateTime은 서울 시각으로 바꾸고, 여러 번 불러도 같은 결과다(날짜가 넘어가는 시각 포함)', () => {
    expect(formatDateTime('2025-03-02T01:02:03Z')).toBe('2025-03-02 10:02:03');
    expect(formatDateTime('2025-12-31T15:30:00Z')).toBe('2026-01-01 00:30:00');
    expect(formatDateTime('2025-12-31T14:59:59Z')).toBe('2025-12-31 23:59:59');
    expect(formatDateTime('2025-03-02T01:02:03Z')).toBe('2025-03-02 10:02:03');
  });

  it('금액 표기는 toLocaleString(ko-KR)과 같다', () => {
    for (const n of [0, 10, 1000, 1234567, 999_999_999_990, 1_000_000_000_000]) {
      expect(formatWon(n)).toBe(`${n.toLocaleString('ko-KR')}원`);
      expect(formatNumber(n)).toBe(n.toLocaleString('ko-KR'));
    }
    expect(formatAmountInput('1234567')).toBe('1,234,567');
  });
});
