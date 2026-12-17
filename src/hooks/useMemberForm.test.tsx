// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { AppProviders } from '../contexts/AppProviders';
import { EMPTY_MEMBER_DRAFT } from '../services/domain/memberRules';
import { hasUnsavedChanges } from './unsavedChanges';
import { useMemberForm } from './useMemberForm';

it('고친 내용이 있을 때만 저장하지 않은 입력으로 알린다', () => {
  // 직분이 빈 예전 성도: 화면이 기본값(성도)을 채워도 고친 것이 아닙니다.
  const initial = { ...EMPTY_MEMBER_DRAFT, name: '김철수', position: '' };
  const { result, unmount } = renderHook(() => useMemberForm({ initial, onSaved: () => undefined }), { wrapper: AppProviders });
  expect(hasUnsavedChanges()).toBe(false);
  act(() => result.current.setField('name')('김철호'));
  expect(hasUnsavedChanges()).toBe(true);
  act(() => result.current.setField('name')('김철수'));
  expect(hasUnsavedChanges()).toBe(false);
  act(() => result.current.setField('name')('김철호'));
  unmount();
  expect(hasUnsavedChanges()).toBe(false);
});
