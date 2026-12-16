// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AppProviders } from '../contexts/AppProviders';
import { useDailyTotals } from './useDailyTotals';

describe('useDailyTotals', () => {
  it('날짜를 바꾸면 현금 계수 금액을 지워, 원래 날짜로 돌아와도 예전 금액이 다시 나타나지 않는다', () => {
    const { result, rerender } = renderHook(({ date }) => useDailyTotals(date), { wrapper: AppProviders, initialProps: { date: '2025-03-02' } });
    act(() => result.current.onCashChange('1234000'));
    expect(result.current.cashInput).toBe('1,234,000');
    rerender({ date: '2025-03-09' });
    expect(result.current.cashInput).toBe('');
    rerender({ date: '2025-03-02' });
    expect(result.current.cashInput).toBe('');
  });

  it('현금 계수는 1원 단위도 받아 차액을 계산한다(헌금 기록이 아니라 10원 단위를 요구하지 않음)', () => {
    const { result } = renderHook(() => useDailyTotals('2025-03-02'), { wrapper: AppProviders });
    act(() => result.current.onCashChange('12345'));
    expect(result.current.diff).toBe(12345 - result.current.total);
    // 숫자가 아닌 글자는 들어가지 않고, 안내는 칸을 비울 때까지 남습니다.
    act(() => result.current.onCashChange('10'));
    act(() => result.current.onCashChange('10만'));
    expect(result.current).toMatchObject({ cashInput: '10', cashProblem: expect.stringContaining('숫자만') });
    act(() => result.current.onCashChange('105'));
    expect(result.current.cashProblem).toContain('숫자만');
    act(() => result.current.onCashChange(''));
    expect(result.current.cashProblem).toBeNull();
  });
});
