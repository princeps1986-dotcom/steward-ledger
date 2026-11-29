// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetAllData } from '../services/backup/backupService';
import { KEYS, transact } from '../services/storage/storageService';
import { OfferingTypeProvider, useOfferingActions, useOfferingTypes } from './OfferingTypeContext';

const wrapper = ({ children }: { children: ReactNode }) => <OfferingTypeProvider>{children}</OfferingTypeProvider>;
const setup = () => renderHook(() => ({ types: useOfferingTypes(), actions: useOfferingActions() }), { wrapper });
const order = (types: { name: string; sortOrder: number }[]) => [...types].sort((a, b) => a.sortOrder - b.sortOrder).map((t) => t.name);

beforeEach(async () => {
  await resetAllData();
});

describe('reorder', () => {
  it('주어진 순서대로 정렬 순서를 1..n으로 다시 매기고, 빠진 종류는 뒤에 붙입니다', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.types.length).toBeGreaterThan(3));
    const all = [...result.current.types].sort((a, b) => a.sortOrder - b.sortOrder);
    const [a, b, c] = all;

    await act(() => result.current.actions.reorder([c.id, a.id]));
    expect(order(result.current.types).slice(0, 3)).toEqual([c.name, a.name, b.name]);
    expect(result.current.types.map((t) => t.sortOrder).sort((x, y) => x - y)).toEqual(all.map((_, i) => i + 1));
  });

  it('없는 id는 무시하고, 비활성 종류도 순서에 포함하며, 다른 값은 바꾸지 않습니다', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.types.length).toBeGreaterThan(3));
    const all = [...result.current.types].sort((a, b) => a.sortOrder - b.sortOrder);
    const last = all[all.length - 1];
    await act(() => result.current.actions.save({ ...last, isActive: false }, last.id));
    await act(() => result.current.actions.reorder(['nope', last.id, all[0].id]));
    expect(order(result.current.types).slice(0, 2)).toEqual([last.name, all[0].name]);
    expect(result.current.types.find((t) => t.id === last.id)).toMatchObject({ isActive: false, quickAmounts: last.quickAmounts });
    expect(result.current.types).toHaveLength(all.length);
  });
});

describe('save', () => {
  it('띄어쓰기만 다른 이름은 같은 종류로 보고 막습니다(불러오기·백업 합치기와 같은 규칙)', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.types.length).toBeGreaterThan(0));
    const { id: _id, ...first } = result.current.types[0];
    const spaced = `${first.name.slice(0, 1)} ${first.name.slice(1)}`;
    let err: string | null = null;
    await act(async () => {
      err = await result.current.actions.save({ ...first, name: spaced });
    });
    expect(err).toBe('같은 이름의 헌금 종류가 있습니다.');
  });

  it('예전에 띄어쓰기만 다르게 만든 종류도 이름을 그대로 두면 고치고 끌 수 있습니다', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.types.length).toBeGreaterThan(0));
    const first = result.current.types[0];
    // 예전 규칙으로 만들어진 중복을 흉내 냅니다(지금 화면으로는 만들 수 없음).
    const spaced = { ...first, id: 'old-dup', name: `${first.name.slice(0, 1)} ${first.name.slice(1)}` };
    await transact(async () => ({ writes: [{ key: KEYS.offeringTypes, value: [...result.current.types, spaced] }], result: undefined }));
    await act(() => result.current.actions.reload());
    const { id, ...rest } = spaced;
    let err: string | null = 'not called';
    await act(async () => {
      err = await result.current.actions.save({ ...rest, isActive: false }, id);
    });
    expect(err).toBeNull();
    expect(result.current.types.find((t) => t.id === id)?.isActive).toBe(false);
  });
});
