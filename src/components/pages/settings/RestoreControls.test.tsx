// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppProviders } from '../../../contexts/AppProviders';
import { useSettingsPage } from '../../../hooks/useSettingsPage';
import { setCurrentUser } from '../../../services/auth/currentUser';
import type { DesktopApi } from '../../../services/desktopBridge';
import { RestoreControls } from './RestoreControls';

const Page = () => <RestoreControls s={useSettingsPage()} />;

beforeEach(() => setCurrentUser({ email: 'a@b.c', role: 'admin' }));
afterEach(() => {
  cleanup();
  setCurrentUser(null);
  delete (window as { desktop?: unknown }).desktop;
});

it('전체 복원은 가장 최근 백업이 골라져 있고, 고른 날짜의 백업을 연다', async () => {
  const inspectBackupFile = vi.fn(async (_file: string) => ({ error: '시험' }));
  const names = ['backup_20261202_120000.slbk', 'backup_20261201_120000.slbk'];
  window.desktop = { inspectBackupFile, listAutoBackups: async () => names.map((name) => ({ path: `auto:${name}`, name })) } as unknown as DesktopApi;
  render(<Page />, { wrapper: AppProviders });
  fireEvent.click(screen.getByRole('button', { name: '백업 파일 복원' }));
  const select = (await screen.findByLabelText('백업 일시')) as HTMLSelectElement;
  expect(select.value).toBe(`auto:${names[0]}`);
  fireEvent.change(select, { target: { value: `auto:${names[1]}` } });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '전체 복원' })));
  expect(inspectBackupFile).toHaveBeenCalledWith(`auto:${names[1]}`);
});

it('자동 백업 폴더를 읽지 못하면 없다고 하지 않고 읽지 못했다고 알린다', async () => {
  window.desktop = { listAutoBackups: async () => Promise.reject(new Error('EPERM')) } as unknown as DesktopApi;
  render(<Page />, { wrapper: AppProviders });
  fireEvent.click(screen.getByRole('button', { name: '백업 파일 복원' }));
  expect(await screen.findByText(/폴더를 읽지 못했습니다/)).toBeTruthy();
});
