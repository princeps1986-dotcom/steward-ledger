import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../contexts/types';
import { addQuickAmount, amountToKorean, MAX_AMOUNT, parseAmount } from './amount';
import { DEFAULT_OFFERING_TYPES } from './offeringDefaults';

describe('amountToKorean', () => {
  it('reads common offering amounts', () => {
    expect(amountToKorean(1000)).toBe('천 원');
    expect(amountToKorean(5000)).toBe('오천 원');
    expect(amountToKorean(10000)).toBe('만 원');
    expect(amountToKorean(100000)).toBe('십만 원');
    expect(amountToKorean(1250000)).toBe('백이십오만 원');
    expect(amountToKorean(10000000)).toBe('천만 원');
  });
  it('reads 억 and 조 units and skips empty groups', () => {
    expect(amountToKorean(100000000)).toBe('일억 원');
    expect(amountToKorean(123456789)).toBe('일억 이천삼백사십오만 육천칠백팔십구 원');
    expect(amountToKorean(100000001)).toBe('일억 일 원');
    expect(amountToKorean(1000000000000)).toBe('일조 원');
  });
  it('returns empty text for non-positive or unsafe values', () => {
    expect(amountToKorean(0)).toBe('');
    expect(amountToKorean(-5)).toBe('');
    expect(amountToKorean(1.5)).toBe('');
  });
});

describe('defaults v2.3', () => {
  it('font scale defaults to normal', () => {
    expect(DEFAULT_SETTINGS.fontScale).toBe('NORMAL');
  });
});

describe('addQuickAmount', () => {
  it('adds up repeated quick amounts', () => {
    expect(addQuickAmount('', 100000)).toBe('100,000');
    expect(addQuickAmount('100,000', 100000)).toBe('200,000');
    expect(addQuickAmount('200,000', 5000)).toBe('205,000');
  });
  it('treats invalid input as zero and refuses to overflow', () => {
    expect(addQuickAmount('abc', 1000)).toBe('1,000');
    expect(addQuickAmount('999,999,999,999,999', 1000)).toBe('999,999,999,999,999');
    expect(addQuickAmount('999,999,999,999', 1000)).toBe('999,999,999,999'); // 1조를 넘기면 그대로
    expect(addQuickAmount('999,999,999,000', 1000)).toBe('1,000,000,000,000');
  });
});

describe('tithe quick amounts (v2.4)', () => {
  it('seed quick amounts are 1,000 / 10,000 / 100,000 / 1,000,000', () => {
    expect(DEFAULT_OFFERING_TYPES.find((t) => t.name === '십일조')!.quickAmounts).toEqual([1000, 10000, 100000, 1000000]);
  });
});

describe('금액 상한(화면 입력·불러오기 공통 1조)', () => {
  it('1조까지는 받고, 넘으면 거절', () => {
    expect(parseAmount(String(MAX_AMOUNT))).toEqual({ kind: 'ok', value: MAX_AMOUNT });
    expect(parseAmount('1,000,000,000,010').kind).toBe('invalid');
  });

  it('10원 단위만 받고 1원 단위는 거절', () => {
    expect(parseAmount('1,010')).toEqual({ kind: 'ok', value: 1010 });
    expect(parseAmount('1,005')).toMatchObject({ kind: 'invalid', reason: expect.stringContaining('10원 단위') });
    expect(parseAmount('7').kind).toBe('invalid');
  });
});
