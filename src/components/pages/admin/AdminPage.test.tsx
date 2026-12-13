// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUser } from '../../../services/auth/currentUser';
import type { DesktopApi, UserEntry } from '../../../services/desktopBridge';
import { AdminPage } from './AdminPage';

// 기간 헌금 삭제 영역은 헌금 저장소가 필요하므로 여기서는 자리만 확인합니다(동작은 yearLock.test.tsx).
vi.mock('../../../contexts/DonationContext', () => ({ useDonationActions: () => ({ deletePeriod: vi.fn() }) }));

const ok = async () => ({ ok: true as const });
const user = (email: string, o: Partial<UserEntry> = {}): UserEntry => ({
  email,
  role: 'finance',
  addedAt: '2026-11-24T00:00:00Z',
  disabled: false,
  pending: false,
  hasPassword: true,
  hasPin: false,
  isDefaultAdmin: false,
  ...o,
});
function setDesktop({ me = 'me@b.c', rebuilt = { at: null as string | null }, approve = ok } = {}) {
  const api = {
    usersList: vi.fn(async () => ({
      users: [
        user('boss@b.c', { role: 'admin', isDefaultAdmin: true }),
        user('me@b.c', { role: 'admin' }),
        user('fin@b.c'),
        user('reset@b.c', { hasPassword: false }),
        user('off@b.c', { disabled: true }),
        user('wait@b.c', { role: 'viewer', pending: true }),
      ],
    })),
    usersLog: vi.fn(async () => ({ log: [], rebuiltAt: rebuilt.at })),
    usersAckRebuilt: vi.fn(async () => ((rebuilt.at = null), { ok: true as const })),
    usersApprove: vi.fn(approve),
    usersRemove: vi.fn(ok),
    usersResetPassword: vi.fn(ok),
    usersSetRole: vi.fn(ok),
    usersSetDisabled: vi.fn(ok),
    cloudStatus: vi.fn(async () => ({ configured: true, endpoint: 'https://r.example.workers.dev', clientId: 'id.access' })),
    verifyListStatus: vi.fn(async () => ({ ready: true, configured: false })),
    verifyListSaveToken: vi.fn(async (t: string): Promise<{ ok: true; added: number } | { error: string }> => (t === 'good' ? { ok: true, added: 2 } : { error: '토큰으로 확인 목록을 읽지 못했습니다.' })),
  };
  window.desktop = api as unknown as DesktopApi;
  setCurrentUser({ email: me, role: 'admin' });
  return api;
}
const rowOf = (email: string) => screen.getAllByRole('row').find((r) => r.textContent?.includes(email))!;
afterEach(() => {
  cleanup();
  delete window.desktop;
  setCurrentUser(null);
});

describe('관리자 탭', () => {
  it('가입 신청은 따로 보이고, 계정 표에는 기본 관리자 표지와 "비밀번호 만들기 전" 상태가 보인다', async () => {
    setDesktop();
    render(<AdminPage />);
    expect(await screen.findByText('fin@b.c')).toBeTruthy();
    expect(screen.getByRole('heading', { name: /가입 신청/ }).textContent).toContain('1');
    expect(within(rowOf('boss@b.c')).getByText('기본 관리자')).toBeTruthy();
    expect(within(rowOf('reset@b.c')).getByText('비밀번호 만들기 전')).toBeTruthy();
    expect(screen.queryByLabelText('등록할 이메일')).toBeNull(); // 등록 양식은 없어짐
  });

  it('가입 신청을 고른 역할로 승인하고, 거절은 확인을 받는다', async () => {
    const api = setDesktop();
    render(<AdminPage />);
    await screen.findByText('wait@b.c');
    fireEvent.change(screen.getByLabelText('wait@b.c 줄 역할'), { target: { value: 'finance' } });
    fireEvent.click(screen.getByRole('button', { name: '승인' }));
    await waitFor(() => expect(api.usersApprove).toHaveBeenCalledWith('wait@b.c', 'finance'));
    fireEvent.click(screen.getByRole('button', { name: '거절' }));
    const dialog = await screen.findByRole('dialog', { name: 'wait@b.c의 가입 신청을 거절할까요?' });
    expect(api.usersRemove).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: '거절' }));
    await waitFor(() => expect(api.usersRemove).toHaveBeenCalledWith('wait@b.c'));
  });

  it('승인을 main이 거절하면 사유를 보여 준다', async () => {
    setDesktop({ approve: async () => ({ error: '관리자는 최대 3명입니다.' }) as never });
    render(<AdminPage />);
    await screen.findByText('wait@b.c');
    fireEvent.click(screen.getByRole('button', { name: '승인' }));
    expect(await screen.findByText('관리자는 최대 3명입니다.')).toBeTruthy();
  });

  it('[이메일 본인 확인 목록]에 토큰을 넣으면 저장하고, 틀리면 사유를 보여 준다', async () => {
    const api = setDesktop();
    render(<AdminPage />);
    const box = await screen.findByLabelText('Cloudflare API 토큰');
    const save = within(box.closest('section')!).getByRole('button', { name: '저장' });
    fireEvent.change(box, { target: { value: 'bad' } });
    fireEvent.click(save);
    expect(await screen.findByText('토큰으로 확인 목록을 읽지 못했습니다.')).toBeTruthy();
    // 토큰은 저장됐지만 기존 계정 넣기만 실패: 오류와 함께 표시는 '토큰 저장됨'
    api.verifyListSaveToken.mockResolvedValueOnce({ error: '토큰은 저장했지만 기존 계정 1명을 확인 목록에 넣지 못했습니다(코드 500).' });
    api.verifyListStatus.mockResolvedValueOnce({ ready: true, configured: true });
    fireEvent.change(box, { target: { value: 'half' } });
    fireEvent.click(save);
    expect(await screen.findByText(/기존 계정 1명을 확인 목록에 넣지 못했습니다/)).toBeTruthy();
    expect(await screen.findByText('토큰 저장됨')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'good' } });
    fireEvent.click(save);
    expect(await screen.findByText(/기존 계정 2명을 확인 목록에 넣었습니다/)).toBeTruthy();
    expect(api.verifyListSaveToken).toHaveBeenLastCalledWith('good');
  });

  it('승인은 됐지만 본인 확인 목록에 넣지 못했으면 경고를 보여 준다', async () => {
    setDesktop({ approve: async () => ({ ok: true, warning: '계정은 바꿨지만 이메일 본인 확인 목록에 넣지 못했습니다' }) as never });
    render(<AdminPage />);
    await screen.findByText('wait@b.c');
    fireEvent.click(screen.getByRole('button', { name: '승인' }));
    expect(await screen.findByText(/본인 확인 목록에 넣지 못했습니다/)).toBeTruthy();
  });

  it('기본 관리자 줄과 내 줄에는 초기화·중지·삭제 단추가 없고, 기본 관리자의 역할은 잠겨 있다', async () => {
    setDesktop();
    render(<AdminPage />);
    await screen.findByText('fin@b.c');
    for (const email of ['boss@b.c', 'me@b.c']) expect(within(rowOf(email)).queryByRole('button')).toBeNull();
    expect((screen.getByLabelText('boss@b.c 역할') as HTMLSelectElement).disabled).toBe(true);
    expect(within(rowOf('off@b.c')).getByRole('button', { name: '다시 사용' })).toBeTruthy();
  });

  it('비밀번호 초기화와 삭제는 확인 창을 거쳐 main에 요청한다', async () => {
    const api = setDesktop();
    render(<AdminPage />);
    await screen.findByText('fin@b.c');
    fireEvent.click(within(rowOf('fin@b.c')).getByRole('button', { name: '비밀번호 초기화' }));
    let dialog = await screen.findByRole('dialog', { name: 'fin@b.c의 비밀번호를 초기화할까요?' });
    fireEvent.click(within(dialog).getByRole('button', { name: '초기화' }));
    await waitFor(() => expect(api.usersResetPassword).toHaveBeenCalledWith('fin@b.c'));
    fireEvent.click(within(rowOf('fin@b.c')).getByRole('button', { name: '삭제' }));
    dialog = await screen.findByRole('dialog', { name: 'fin@b.c 계정을 지울까요?' });
    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    expect(api.usersRemove).not.toHaveBeenCalled();
  });

  it('역할을 바꾸고 사용을 중지하면 main에 요청한다', async () => {
    const api = setDesktop();
    render(<AdminPage />);
    await screen.findByText('fin@b.c');
    fireEvent.change(screen.getByLabelText('fin@b.c 역할'), { target: { value: 'viewer' } });
    await waitFor(() => expect(api.usersSetRole).toHaveBeenCalledWith('fin@b.c', 'viewer'));
    fireEvent.click(within(rowOf('fin@b.c')).getByRole('button', { name: '사용 중지' }));
    await waitFor(() => expect(api.usersSetDisabled).toHaveBeenCalledWith('fin@b.c', true));
  });

  it('내 역할을 낮추려면 확인을 받고, [취소]하면 바꾸지 않는다', async () => {
    const api = setDesktop();
    render(<AdminPage />);
    await screen.findByText('fin@b.c');
    fireEvent.change(screen.getByLabelText('me@b.c 역할'), { target: { value: 'viewer' } });
    expect(await screen.findByRole('dialog', { name: '내 역할을 바꿀까요?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(api.usersSetRole).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('me@b.c 역할'), { target: { value: 'viewer' } });
    fireEvent.click(await screen.findByRole('button', { name: '바꾸기' }));
    await waitFor(() => expect(api.usersSetRole).toHaveBeenCalledWith('me@b.c', 'viewer'));
  });

  it('계정 목록이 새로 만들어졌으면 경고를 보이고, [확인했습니다]를 누르면 사라진다', async () => {
    const api = setDesktop({ rebuilt: { at: '2026-11-24T03:00:00Z' } });
    render(<AdminPage />);
    expect((await screen.findByRole('alert')).textContent).toContain('계정 목록이 새로 만들어졌습니다');
    fireEvent.click(screen.getByRole('button', { name: '확인했습니다' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(api.usersAckRebuilt).toHaveBeenCalled();
  });

  it('보고서 클라우드 연결과 기간 헌금 삭제 영역이 있다', async () => {
    setDesktop();
    render(<AdminPage />);
    expect(await screen.findByText('기간 헌금 삭제')).toBeTruthy();
    expect(screen.getByRole('region', { name: /보고서 클라우드 연결/ })).toBeTruthy();
    expect(await screen.findByDisplayValue('https://r.example.workers.dev')).toBeTruthy();
  });
});
