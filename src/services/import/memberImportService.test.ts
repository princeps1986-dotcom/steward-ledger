import { describe, expect, it } from 'vitest';
import { applyImport, buildPreview, importedLast4, LINE_KEY, normalizeRows, parsePastedTable } from './memberImportService';
import { applyMemberSave, EMPTY_MEMBER_DRAFT } from '../domain/memberRules';

describe('연락처 뒷자리(성도·헌금 가져오기 공통)', () => {
  it('전화번호 전체는 뒷4자리로, 엑셀이 지운 앞자리 0은 되돌리고 알린다', () => {
    const preview = buildPreview(normalizeRows([{ 이름: '김철수', 연락처뒷4자리: '010-1234-5678' }, { 이름: '이영희', 연락처뒷4자리: '123' }, { 이름: '박민수', 연락처뒷4자리: '' }]), []);
    expect(preview.map((r) => [r.status, r.phoneLast4])).toEqual([['WARN', '5678'], ['WARN', '0123'], ['OK', '']]);
    expect(preview[0].messages.join()).toContain('뒷4자리만');
  });

  it('전화번호 하나로 보이는 값만 자르고, 오타·번호 둘·내선·엑셀 지수 표기는 짐작하지 않고 오류로 막는다', () => {
    const ok = { '010-1234-5678': '5678', '01012345678': '5678', '1012345678': '5678', '(02) 555-1111': '1111', '010.1234.5678': '5678', '０１０－１２３４－５６７８': '5678', '1234': '1234', '123': '0123' };
    for (const [raw, last4] of Object.entries(ok)) expect(importedLast4(raw), raw).toBe(last4);
    for (const raw of ['56781', '123456', '010-1234-5678 / 02-555-1111', '010 1234 5678 내선 12', '1.01E+10']) expect(importedLast4(raw), raw).not.toHaveLength(4);
    const preview = buildPreview(normalizeRows([{ 이름: '김철수', 연락처뒷4자리: '56781' }, { 이름: '이영희', 연락처뒷4자리: '없음' }]), []);
    expect(preview.map((r) => [r.status, r.phoneLast4])).toEqual([['ERROR', '56781'], ['OK', '']]);
    expect(preview[0].messages.join()).toContain('읽을 수 없습니다');
  });
});

describe('성도 명단 붙여넣기(이름만 읽음)', () => {
  it('이름 한 열을 읽고 미리보기까지 이어진다', () => {
    const raw = parsePastedTable('\n이름\r\n김철수\n\n이영희\n');
    expect(raw.map((r) => r.이름)).toEqual(['김철수', '이영희']);
    expect(raw[1][LINE_KEY]).toBe('4'); // 제목 1행, 중간 빈 줄도 번호를 차지
    const preview = buildPreview(normalizeRows(raw), []);
    expect(preview.map((r) => r.status)).toEqual(['OK', 'OK']);
  });

  it.each(['성명', '성도명', '성도'])('제목 "%s"도 이름 열로 읽는다', (h) => {
    expect(parsePastedTable(`${h}\n김철수`).map((r) => r.이름)).toEqual(['김철수']);
  });

  it('다른 열이 있어도 이름만 읽고, 이름이 빈 줄은 건너뛴다', () => {
    const raw = parsePastedTable('직분\t성도명\t대표자여부\n집사\t김철수\tY\n권사\t\tN');
    expect(raw).toEqual([{ 이름: '김철수', [LINE_KEY]: '2' }]);
  });

  it('미리보기 행 번호는 원본 줄 번호(빈 줄 포함)를 쓴다', () => {
    const preview = buildPreview(normalizeRows(parsePastedTable('이름\n김철수\n\n이영희')), []);
    expect(preview.map((r) => r.line)).toEqual([2, 4]);
  });

  it('띄어쓰기만 다른 이름은 같은 사람으로 본다(기존 성도·목록 안·대표자)', () => {
    const existing = [{ id: 'k', name: '김철수', position: '', isActive: true, isFamilyHead: true, familyGroupId: 'k', createdAt: '', updatedAt: '' }];
    const rows = normalizeRows([
      { 이름: '김 철수' },
      { 이름: '이영희' },
      { 이름: '이 영희' },
      { 이름: '박민수', 대표자여부: 'N', 대표자이름: '김철 수' },
    ]);
    const preview = buildPreview(rows, existing);
    expect(preview.map((r) => r.status)).toEqual(['DUPLICATE', 'OK', 'ERROR', 'OK']);
    expect(preview[3].headRef).toEqual({ kind: 'EXISTING', memberId: 'k' });
  });

  it('동명이인 중 연락처까지 같은 성도를 덮어쓴다(연락처 없는 동명이인이 먼저 있어도)', () => {
    const base = { position: '', isActive: true, isFamilyHead: false, createdAt: '', updatedAt: '' };
    const existing = [
      { ...base, id: 'a', name: '김철수' },
      { ...base, id: 'b', name: '김철수', phoneLast4: '1234' },
    ];
    const preview = buildPreview(normalizeRows([{ 이름: '김철수', 직분: '장로', 연락처뒷4자리: '1234' }]), existing);
    expect(preview[0].duplicateOfId).toBe('b');
    const { members } = applyImport(preview, new Set([preview[0].rowNo]), existing);
    expect(members.map((m) => [m.id, m.phoneLast4, m.position])).toEqual([
      ['a', undefined, ''],
      ['b', '1234', '장로'],
    ]);
  });

  it('이름 제목이 없으면 안내 오류', () => {
    expect(() => parsePastedTable('')).toThrow('제목 줄');
    expect(() => parsePastedTable('김철수\n이영희')).toThrow('이름·성명·성도명·성도');
  });

  it('같은 기존 성도를 가리키는 두 번째 행은 막아, 둘 다 덮어써도 한 사람이 빠지지 않는다', () => {
    const saved = applyMemberSave([], { ...EMPTY_MEMBER_DRAFT, name: '김철수', position: '집사' });
    if (!saved.ok) throw new Error('준비 실패');
    const rows = normalizeRows([
      { 이름: '김철수', 직분: '집사', 연락처뒷4자리: '1111' },
      { 이름: '김철수', 직분: '장로', 연락처뒷4자리: '2222' },
    ]);
    const preview = buildPreview(rows, saved.members);
    expect(preview.map((r) => r.status)).toEqual(['DUPLICATE', 'ERROR']);
    expect(preview[1].messages[0]).toContain('2행과 같은 기존 성도');
    const { members, stats } = applyImport(preview, new Set([2, 3]), saved.members);
    expect(members.map((m) => m.phoneLast4)).toEqual(['1111']);
    expect(stats).toMatchObject({ overwritten: 1, errors: 1 });
    // 앞 행을 제외하면 뒤 행을 덮어쓸 수 있고, 기존 성도에 연락처를 넣으면 뒤 행은 새 성도가 됩니다.
    expect(buildPreview(rows.slice(1), saved.members)[0].status).toBe('DUPLICATE');
    expect(buildPreview(rows, [{ ...saved.members[0], phoneLast4: '1111' }]).map((r) => r.status)).toEqual(['DUPLICATE', 'OK']);
  });
});

it('전각 숫자 연락처도 보통 숫자로 읽는다', () => {
  expect(buildPreview(normalizeRows([{ 이름: '김철수', 연락처뒷4자리: '１２３４' }]), [])[0].phoneLast4).toBe('1234'); // 원래 값은 미리보기에서 읽음
});
