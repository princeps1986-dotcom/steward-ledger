// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { AppProviders } from '../../../contexts/AppProviders';
import { DailyTotalsBar } from './DailyTotalsBar';

it('현금 계수 칸에 다른 글자를 눌러도 안내와 함께 차액을 계속 보여 준다', async () => {
  render(<DailyTotalsBar date="2025-03-02" />, { wrapper: AppProviders });
  const cash = await screen.findByLabelText('현금 계수 금액');
  fireEvent.change(cash, { target: { value: '50000' } });
  fireEvent.change(cash, { target: { value: '50,000원' } });
  expect(screen.getByText(/숫자만 넣을 수 있습니다/)).toBeTruthy();
  expect(screen.getByText(/차액 \+50,000원/)).toBeTruthy();
});
