// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { AppProviders } from '../contexts/AppProviders';
import { hasUnsavedChanges } from './unsavedChanges';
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

it('종류 창에 고친 내용이 있을 때만 저장하지 않은 입력으로 알린다', async () => {
  const { result } = renderHook(() => useOfferingsPage(), { wrapper: AppProviders });
  await waitFor(() => expect(result.current.rows.length).toBeGreaterThan(0));
  await waitFor(() => expect(hasUnsavedChanges()).toBe(false));
  for (const open of [() => result.current.openNew(), () => result.current.openEdit(result.current.rows[0].type)]) {
    act(open);
    expect(hasUnsavedChanges()).toBe(false);
    act(() => result.current.setField('name')('새 이름'));
    expect(hasUnsavedChanges()).toBe(true);
    act(() => result.current.close());
    expect(hasUnsavedChanges()).toBe(false);
  }
});
