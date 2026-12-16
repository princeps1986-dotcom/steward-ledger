// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { AppProviders } from '../contexts/AppProviders';
import { useOfferingsPage } from './useOfferingsPage';

it('금액 단추는 /로만 나누고, 쉼표·공백으로 나눈 금액을 하나로 붙여 저장하지 않는다', async () => {
  const { result } = renderHook(() => useOfferingsPage(), { wrapper: AppProviders });
  await waitFor(() => expect(result.current.rows.length).toBeGreaterThan(0));
  const submit = async (text: string) => {
    act(() => result.current.openEdit(result.current.rows[0].type));
    act(() => result.current.setField('quickAmountsText')(text));
    await act(async () => void (await result.current.submit()));
  };
  await submit(' 10,000 / 50000 ');
  expect(result.current.error).toBeNull();
  expect(result.current.rows[0].quickLabel).toBe('10,000 / 50,000');
  for (const text of ['20,000, 30,000', '20000 30000', '20,000,30,000', '20000,30000', '2만']) {
    await submit(text);
    expect(result.current.error).toContain('/로 나눠');
  }
  expect(result.current.rows[0].quickLabel).toBe('10,000 / 50,000');
});
