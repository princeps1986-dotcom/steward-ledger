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
});
