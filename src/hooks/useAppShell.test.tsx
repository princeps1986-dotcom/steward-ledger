// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Donation } from '../contexts/types';
import { AppProviders } from '../contexts/AppProviders';
import { useSettings, useSettingsActions, useSettingsSelector } from '../contexts/SettingsContext';
import type { DesktopApi } from '../services/desktopBridge';
import { runBeforeSignOut } from '../services/auth/closing';
import { setCurrentUser } from '../services/auth/currentUser';
import { withRestoring } from '../services/backup/backupBusy';
import { resetAllData } from '../services/backup/backupService';
import { db } from '../services/storage/db';
import { KEYS } from '../services/storage/keys';
import { monthWrite, transact } from '../services/storage/storageService';
import { useUnsavedChanges } from './unsavedChanges';
import { manualBackupReminder, pastYearsReminder, useAutoBackupBridge, useBackupReminder } from './useAppShell';

type Status = { ok: boolean; at: string; error?: string } | null;

/** 화면 쪽에서 쓰는 main API만 흉내 냅니다. 지난 종료 백업 결과는 status로 정하고, 백업 세션은 줄을 버립니다. */
function stubDesktop(status: Promise<Status>) {
  const api = {
    onBackupRequest: () => () => undefined,
    onBackupCancelled: () => () => undefined,
    getAutoBackupStatus: () => status,
    ackAutoBackupStatus: async () => undefined,
    backupBegin: async () => 1,
    backupWrite: async () => true,
    backupRestart: async () => 1,
    backupAbort: async () => true,
    backupEnd: async () => 'C:/x/autosave.slbk',
  } as unknown as DesktopApi;
  Object.assign(window, { desktop: api });
}

/** 10분 주기 백업의 콜백을 잡아 두었다가 바로 부릅니다(실제로 10분을 기다리지 않음). */
function captureInterval(): () => void {
  let cb: (() => void) | null = null;
  vi.spyOn(window, 'setInterval').mockImplementation(((fn: () => void) => ((cb = fn), 1)) as typeof window.setInterval);
  return () => cb!();
}

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await act(() => new Promise((r) => setTimeout(r, 10)));
  expect(ok()).toBe(true);
};

const render = () =>
  renderHook(() => ({ bridge: useAutoBackupBridge(), settings: useSettings(), loaded: useSettingsSelector((s) => s.loaded), actions: useSettingsActions() }), { wrapper: AppProviders });

const d = { id: 'a', date: '2026-03-01', memberId: null, donorDisplayName: '무명1', offeringTypeId: 't', amount: 1000, createdAt: 'c', updatedAt: 'x' } as Donation;

beforeEach(async () => {
  await db.kv.clear();
  await db.donations.clear();
});
afterEach(() => {
  setCurrentUser(null);
  vi.restoreAllMocks();
  delete (window as { desktop?: unknown }).desktop;
});

describe('useAutoBackupBridge 백업 시각 기록', () => {
  it('10분 백업 파일을 저장했으면 백업 시각을 적지 못해도 실패로 알리지 않는다', async () => {
    setCurrentUser({ email: 'a@b.c', role: 'admin' });
    stubDesktop(Promise.resolve(null));
    const tick = captureInterval();
    await transact(async () => ({ writes: [monthWrite('2026-03', [d])], result: 0 })); // 바뀐 연도 목록이 없어 전체를 담는 백업
    await db.kv.delete(KEYS.dirtyYears);
    const { result } = render();
    await until(() => result.current.loaded);
    const put = db.kv.bulkPut.bind(db.kv) as (v: unknown[], k: string[]) => Promise<unknown>;
    const spy = vi.spyOn(db.kv, 'bulkPut').mockImplementation(((v: unknown[], k: string[]) => (k.includes(KEYS.settings) ? Promise.reject(new Error('디스크 가득')) : put(v, k))) as unknown as typeof db.kv.bulkPut);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    act(() => tick());
    await until(() => result.current.bridge.autoSave?.state === 'done');
    expect(spy).toHaveBeenCalled();
    expect(log).toHaveBeenCalled();
    expect(result.current.bridge.failures).toEqual([null, null]);
  });

  it('지난 종료 백업이 성공했으면 종료 백업 시각을 남기고, 전체 백업 시각은 더 새로울 때만 바꾼다', async () => {
    let resolve!: (s: Status) => void;
    stubDesktop(new Promise((r) => (resolve = r)));
    const { result } = render();
    await until(() => result.current.loaded);
    const newer = '2026-11-21T09:00:00.000Z';
    await act(() => result.current.actions.update({ lastBackupAt: newer }));
    await act(async () => resolve({ ok: true, at: '2026-11-20T09:00:00.000Z' }));
    await until(() => result.current.settings.lastCloseBackupAt === '2026-11-20T09:00:00.000Z');
    expect(result.current.settings.lastBackupAt).toBe(newer); // 더 오래된 종료 백업으로 되돌리지 않음
  });

  it('처음이면 종료 백업 시각이 전체 백업 시각도 되고, 실패한 종료 백업은 시각을 남기지 않는다', async () => {
    stubDesktop(Promise.resolve({ ok: true, at: '2026-11-20T09:00:00.000Z' }));
    const first = render();
    await until(() => first.result.current.settings.lastBackupAt === '2026-11-20T09:00:00.000Z');
    expect(first.result.current.settings.lastCloseBackupAt).toBe('2026-11-20T09:00:00.000Z');
    first.unmount();

    stubDesktop(Promise.resolve({ ok: false, at: '2026-11-22T09:00:00.000Z', error: '사용자가 백업 없이 종료함' }));
    const second = render();
    await until(() => second.result.current.bridge.failures.some(Boolean));
    expect(second.result.current.settings.lastCloseBackupAt).toBe('2026-11-20T09:00:00.000Z');
    expect(second.result.current.settings.lastBackupAt).toBe('2026-11-20T09:00:00.000Z');
  });

  it('10분 백업이 바뀐 연도만 담으면 전체 백업 시각을 바꾸지 않고, 전체를 담으면 바꾼다', async () => {
    await transact(async () => ({ writes: [monthWrite('2026-03', [d])], result: 0 })); // 변경 있음, 바뀐 연도 2026
    stubDesktop(Promise.resolve(null));
    const tick = captureInterval();
    const { result } = render();
    await until(() => result.current.loaded);

    act(() => tick());
    await until(() => result.current.bridge.autoSave?.state === 'done');
    expect(result.current.settings.lastBackupAt).toBeNull();

    // 바뀐 연도를 모르는 변경(목록 없음)이면 전체를 담습니다.
    await db.kv.put(true, KEYS.dirty);
    await db.kv.delete(KEYS.dirtyYears);
    act(() => tick());
    await until(() => result.current.settings.lastBackupAt !== null);
  });
});

describe('위쪽 안내 배너', () => {
  const marker = { startedAt: '2026-12-16T00:00:00.000Z', years: ['2025'] };
  const setMarker = (value: unknown) => transact(async () => ({ writes: [{ key: KEYS.restoreMarker, value }], result: 0 }));
  const banner = (failures: (string | null)[] = []) => renderHook((p: { failures: (string | null)[] }) => useBackupReminder(p.failures, () => undefined), { wrapper: AppProviders, initialProps: { failures } });

  it('복원 표시를 읽지 못하면 확인하지 못했다고 알린다', async () => {
    const get = db.kv.get.bind(db.kv);
    vi.spyOn(db.kv, 'get').mockImplementation(((key: string) => (key === KEYS.restoreMarker ? Promise.reject(new Error('읽기 실패')) : get(key))) as typeof db.kv.get);
    const { result } = banner();
    await until(() => !!result.current.text?.startsWith('지난 복원이 끝까지 되었는지 확인하지 못했습니다'));
  });

  it('앱을 쓰는 중에 복원이 끊기면 바로 알리고, 복원하는 동안과 복원·초기화를 마친 뒤에는 알리지 않는다', async () => {
    const { result } = banner();
    let end!: () => void;
    let run!: Promise<void>;
    act(() => void (run = withRestoring(() => new Promise<void>((ok) => (end = ok)))));
    await act(() => setMarker(marker));
    await act(() => new Promise((ok) => setTimeout(ok, 50)));
    expect(result.current.text).toBeNull(); // 복원하는 중의 표시는 정상
    await act(async () => (end(), run));
    await until(() => !!result.current.text?.includes('2025년은 일부만'));
    await act(() => resetAllData());
    await until(() => result.current.text === null);
  });

  it('안내를 하나 닫아도 나중에 생긴 다른 실패는 보여 주고, 실패가 겹치면 하나씩 보여 준다', async () => {
    await setMarker(marker);
    const { result, rerender } = banner();
    await until(() => !!result.current.text?.includes('2025년'));
    act(() => result.current.dismiss());
    expect(result.current.visible).toBe(false);
    rerender({ failures: ['주기 백업 실패', '종료 백업 실패'] });
    expect(result.current).toMatchObject({ visible: true, text: '주기 백업 실패', tone: 'error' });
    act(() => result.current.dismiss());
    expect(result.current.text).toBe('종료 백업 실패');
  });
});

describe('useAutoBackupBridge 창을 닫을 때', () => {
  it('저장하지 않은 입력이 있으면 백업 전에 알리고(main이 닫을지 물음), 버리고 닫기를 고르면 백업을 만든다', async () => {
    stubDesktop(Promise.resolve(null));
    type Handler = (o: { discardUnsaved: boolean }) => Promise<unknown>;
    let onClose: Handler | null = null;
    Object.assign(window.desktop!, { onBackupRequest: (h: Handler) => ((onClose = h), () => undefined) });
    renderHook(() => (useUnsavedChanges(true), useAutoBackupBridge()), { wrapper: AppProviders });
    await until(() => onClose !== null);
    expect(await onClose!({ discardUnsaved: false })).toEqual({ unsaved: true });
    expect(await onClose!({ discardUnsaved: true })).not.toEqual({ unsaved: true });
  });
});

describe('useAutoBackupBridge 로그아웃할 때', () => {
  it('바뀐 것이 있으면 종료 백업(backup_*)을 만들고 마지막 종료 백업 시각을 남기며, 바뀐 것이 없으면 만들지 않는다', async () => {
    stubDesktop(Promise.resolve(null));
    const begin = vi.fn(async () => 1);
    Object.assign(window.desktop!, { backupBegin: begin, backupEnd: async () => 'C:/x/backup_20261218_120000.slbk' });
    setCurrentUser({ email: 'a@b.c', role: 'admin' });
    await transact(async () => ({ writes: [monthWrite('2026-03', [d])], result: 0 }));
    const { result } = render();
    await until(() => result.current.loaded);
    let failure: string | null = 'x';
    await act(async () => {
      failure = await runBeforeSignOut();
    });
    expect(failure).toBeNull();
    expect(begin).toHaveBeenCalledWith({ kind: 'close' });
    await until(() => !!result.current.settings.lastCloseBackupAt);
    expect(result.current.bridge.loggingOut).toBe(false);
    await act(async () => {
      failure = await runBeforeSignOut();
    });
    expect(begin).toHaveBeenCalledTimes(1); // 방금 백업해 바뀐 것이 없음
  });

  it('백업에 실패하면 안내를 돌려준다(로그아웃은 막지 않음)', async () => {
    stubDesktop(Promise.resolve(null));
    Object.assign(window.desktop!, { backupEnd: async () => { throw new Error('디스크 가득 참'); } });
    setCurrentUser({ email: 'a@b.c', role: 'admin' });
    await transact(async () => ({ writes: [monthWrite('2026-03', [d])], result: 0 }));
    const { result } = render();
    await until(() => result.current.loaded);
    let failure: string | null = null;
    await act(async () => {
      failure = await runBeforeSignOut();
    });
    expect(failure).toContain('로그아웃 전 자동 백업에 실패했습니다');
    expect(failure).toContain('디스크 가득 참');
  });
});

describe('직접 백업 권고', () => {
  const now = Date.parse('2026-11-29T00:00:00.000Z');
  it('가장 최근 연도의 직접 백업이 없거나 30일 지났으면 권하고, 그 안이면 권하지 않는다', () => {
    expect(manualBackupReminder('2026', undefined, now)).toContain('2026년 헌금을 백업 파일로 직접 저장한 적이 없습니다');
    expect(manualBackupReminder('2026', '2026-10-01T00:00:00.000Z', now)).toContain('59일');
    expect(manualBackupReminder('2026', '2026-11-20T00:00:00.000Z', now)).toBeNull();
  });

  it('지난 연도는 저장한 적이 없거나, 그 해 안에 저장했거나, 저장한 뒤 바뀌었으면 권하고 최근 연도는 보지 않는다', () => {
    const years = ['2023', '2024', '2025', '2026', '2027'];
    const at = { '2024': '2025-02-01T00:00:00.000Z', '2025': '2026-02-01T00:00:00.000Z', '2026': '2026-12-10T00:00:00.000Z' };
    expect(pastYearsReminder(years, at, ['2025', '2027'])).toContain('(2023, 2025, 2026년)');
    expect(pastYearsReminder(['2024', '2027'], at, [])).toBeNull();
    expect(pastYearsReminder(['2027'], {}, ['2027'])).toBeNull();
  });
});
