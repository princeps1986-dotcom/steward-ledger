// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { setCurrentUser } from '../services/auth/currentUser';
import type { Role } from '../services/auth/roles';
import type { DesktopApi } from '../services/desktopBridge';
import { useUnsavedChanges } from './unsavedChanges';
import { pageAllowed, useAppNav, visiblePages } from './useAppShell';

const login = (role: Role | null) => {
  window.desktop = {} as DesktopApi;
  setCurrentUser(role ? { email: 'a@b.c', role } : null);
};
const keys = () => visiblePages().map((p) => p.key);

afterEach(() => {
  delete window.desktop;
  setCurrentUser(null);
});

describe('역할별 메뉴', () => {
  it('브라우저(시연) 모드와 재정담당은 관리자 탭 말고 모든 메뉴를 보고, PC앱 관리자만 관리자 탭을 더 본다', () => {
    expect(keys()).toEqual(['input', 'reports', 'members', 'offerings', 'settings', 'help']);
    login('admin');
    expect(keys()).toEqual(['input', 'reports', 'members', 'offerings', 'settings', 'admin', 'accountLog', 'help']);
    login('finance');
    expect(keys()).toEqual(['input', 'reports', 'members', 'offerings', 'settings', 'help']);
  });

  it('열람자는 보고서·설정만 본다(설명서도 못 봄)', () => {
    login('viewer');
    expect(keys()).toEqual(['reports', 'settings']);
    expect(pageAllowed('help')).toBe(false);
    expect(pageAllowed('input')).toBe(false);
    expect(pageAllowed('members')).toBe(false);
    expect(pageAllowed('admin')).toBe(false);
    expect(pageAllowed('accountLog')).toBe(false);
  });

  it('열람자는 보고서 화면으로 시작하고, 허용되지 않은 페이지로는 이동할 수 없다(직접 여는 경로 차단)', () => {
    login('viewer');
    const { result } = renderHook(() => useAppNav());
    expect(result.current.page).toBe('reports');
    act(() => result.current.setPage('input'));
    expect(result.current.page).toBe('reports');
    act(() => result.current.setPage('members'));
    expect(result.current.page).toBe('reports');
    act(() => result.current.setPage('help'));
    expect(result.current.page).toBe('reports');
    act(() => result.current.setPage('settings'));
    expect(result.current.page).toBe('settings');
  });

  it('재정담당·관리자는 헌금 입력 화면으로 시작한다', () => {
    login('finance');
    expect(renderHook(() => useAppNav()).result.current.page).toBe('input');
  });

  it('역할이 없는 PC앱(로그인 전)은 설정만 열린다', () => {
    login(null);
    expect(keys()).toEqual(['settings']);
  });

  it('저장하지 않은 입력이 있으면 메뉴를 바로 옮기지 않고 묻는다: 머무르면 그대로, 버리면 옮긴다', () => {
    login('finance');
    const { result, rerender } = renderHook(({ dirty }) => (useUnsavedChanges(dirty), useAppNav()), { initialProps: { dirty: true } });
    act(() => result.current.setPage('reports'));
    expect(result.current.page).toBe('input');
    expect(result.current.leaveTo).toBe('reports');
    act(() => result.current.cancelLeave());
    expect(result.current.leaveTo).toBe(null);
    expect(result.current.page).toBe('input');
    act(() => result.current.setPage('reports'));
    act(() => result.current.confirmLeave());
    expect(result.current.page).toBe('reports');
    rerender({ dirty: false }); // 저장했거나 입력을 비우면 묻지 않음
    act(() => result.current.setPage('settings'));
    expect(result.current.page).toBe('settings');
  });
});
