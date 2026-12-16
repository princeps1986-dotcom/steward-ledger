// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { AppProviders } from '../contexts/AppProviders';
import { useSettingsActions, useSettingsSelector } from '../contexts/SettingsContext';
import { useChurchInfoForm } from './useChurchInfoForm';

it('다른 설정이 저장돼도 입력하던 교회 정보를 지우지 않고, 교회 정보가 바뀌면 새 값으로 채운다', async () => {
  const { result } = renderHook(() => ({ form: useChurchInfoForm(), settings: useSettingsActions(), loaded: useSettingsSelector((s) => s.loaded) }), { wrapper: AppProviders });
  await waitFor(() => expect(result.current.loaded).toBe(true));
  const type = () =>
    act(() => {
      result.current.form.set('address', '서울시 새 주소');
      result.current.form.set('sealImage', 'data:image/png;base64,AAAA');
    });
  const typed = { address: '서울시 새 주소', sealImage: 'data:image/png;base64,AAAA' };

  // 교회 정보를 한 번도 저장하지 않은 새 PC
  type();
  await act(() => result.current.settings.markBackupDone());
  expect(result.current.form.draft).toMatchObject(typed);

  // 저장한 적이 있는 PC
  act(() => result.current.form.cancel());
  act(() => result.current.form.set('name', '은혜교회'));
  await act(async () => void (await result.current.form.save()));
  expect(result.current.form.dirty).toBe(false);
  type();
  await act(() => result.current.settings.update({ largeAmountThreshold: 2_000_000 }));
  expect(result.current.form.draft).toMatchObject({ name: '은혜교회', ...typed });
  expect(result.current.form.dirty).toBe(true);
  act(() => result.current.form.cancel());
  expect(result.current.form.draft).toMatchObject({ name: '은혜교회', address: '' });

  await act(() => result.current.settings.update((cur) => ({ churchInfo: { ...cur.churchInfo!, name: '사랑교회' } })));
  expect(result.current.form.draft.name).toBe('사랑교회');
});
