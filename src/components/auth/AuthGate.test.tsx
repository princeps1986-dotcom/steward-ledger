// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { currentUser, setCurrentUser } from '../../services/auth/currentUser';
import { prepareData, startOver, type PrepareOutcome } from '../../services/auth/prepareData';
import type { Role } from '../../services/auth/roles';
import type { DesktopApi } from '../../services/desktopBridge';
import { AuthGate } from './AuthGate';

vi.mock('../../services/auth/prepareData', () => ({ prepareData: vi.fn(), startOver: vi.fn() }));
const prepare = vi.mocked(prepareData);
const restart = vi.mocked(startOver);

type Login = { email: string; role: Role } | { error: string; waitSeconds?: number };
type Lookup = { state: 'unknown' | 'pending' | 'noPassword' | 'active' | 'disabled'; isDefaultAdmin: boolean; waitSeconds?: number };
function setDesktop(o: { email?: string | null; login?: () => Promise<Login>; lookup?: Lookup } = {}) {
  const api = {
    authStatus: vi.fn(async () => ({ email: o.email ?? null, role: o.email ? ('admin' as const) : null, locked: false, hasPin: false })),
    authLookup: vi.fn(async () => o.lookup ?? { state: 'active' as const, isDefaultAdmin: false }),
    authLogin: vi.fn(o.login ?? (async () => ({ email: 'a@b.c', role: 'finance' as const }))),
    authSignUp: vi.fn(async () => ({ ok: true as const })),
    authCreatePassword: vi.fn(async () => ({ ok: true as const })),
    authRecover: vi.fn(async (): Promise<{ ok: true } | { error: string }> => ({ ok: true })),
    authVerifyEmail: vi.fn(async (): Promise<{ ok: true } | { error: string }> => ({ ok: true })),
    onBackupRequest: vi.fn((_handler: () => Promise<unknown>) => () => undefined),
    onSystemLock: vi.fn(() => () => undefined),
    listAutoBackups: vi.fn(async (): Promise<{ path: string; name: string }[]> => []),
    verifyBackupFile: vi.fn(async (path: string) => (path === 'auto:b' ? '' : '다른 PC')),
  };
  window.desktop = api as unknown as DesktopApi;
  return api;
}
const PW = 'Passw0rd!';
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
/** 이메일을 넣고 [다음] */
async function enterEmail(email = 'a@b.c') {
  type('이메일', email);
  fireEvent.click(await screen.findByRole('button', { name: '다음' }));
}
/** 이메일 → 비밀번호 → [로그인] */
async function signIn() {
  await screen.findByLabelText('이메일');
  await enterEmail();
  await screen.findByRole('heading', { name: '비밀번호 입력' });
  type('비밀번호', PW);
  fireEvent.click(screen.getByRole('button', { name: '로그인' }));
}
const app = <AuthGate>앱 내용</AuthGate>;
const okOutcome: PrepareOutcome = { ok: true };

describe('AuthGate', () => {
  beforeEach(() => {
    prepare.mockReset().mockResolvedValue(okOutcome);
    restart.mockReset().mockResolvedValue(okOutcome);
    setCurrentUser(null);
  });
  afterEach(() => {
    cleanup();
    delete window.desktop;
  });

  it('브라우저(시연) 모드는 로그인 없이 바로 앱을 보여 준다', () => {
    render(app);
    expect(screen.getByText('앱 내용')).toBeTruthy();
    expect(prepare).not.toHaveBeenCalled();
  });

  it('PC앱: 로그인하면 데이터를 준비한 뒤 앱을 보여 주고, 지금 사용자를 기록해 둔다', async () => {
    const api = setDesktop();
    render(app);
    await signIn();
    await waitFor(() => expect(api.authLogin).toHaveBeenCalledWith({ email: 'a@b.c', password: PW }));
    expect(await screen.findByText('앱 내용')).toBeTruthy();
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(currentUser()).toEqual({ email: 'a@b.c', role: 'finance' });
  });

  it('로그인 전에는 앱 내용이 화면에 없다', async () => {
    setDesktop();
    render(app);
    await screen.findByLabelText('이메일');
    expect(screen.queryByText('앱 내용')).toBeNull();
    expect(prepare).not.toHaveBeenCalled();
  });

  it('main에 로그인이 남아 있으면(화면만 다시 불러옴) 바로 데이터를 준비해 이어서 쓴다', async () => {
    setDesktop({ email: 'a@b.c' });
    render(app);
    expect(await screen.findByText('앱 내용')).toBeTruthy();
    expect(currentUser()).toEqual({ email: 'a@b.c', role: 'admin' });
  });

  it('데이터 준비 중에는 앱을 그리지 않고 진행 상황을 보여 준다', async () => {
    setDesktop({ email: 'a@b.c' });
    let done: (r: PrepareOutcome) => void = () => undefined;
    prepare.mockImplementation((_api, onProgress) => {
      onProgress?.(2, 5);
      return new Promise<PrepareOutcome>((r) => (done = r));
    });
    render(app);
    expect((await screen.findByRole('status')).textContent).toContain('(2/5)');
    expect(screen.queryByText('앱 내용')).toBeNull();
    done(okOutcome);
    expect(await screen.findByText('앱 내용')).toBeTruthy();
  });

  it('비밀번호가 틀리면 칸 아래에 사유를 보여 주고 앱은 열리지 않으며, 5번 틀려 막히면 기다리는 안내로 간다', async () => {
    const api = setDesktop({ login: async () => ({ error: '비밀번호가 맞지 않습니다. (남은 시도 4회)' }) });
    render(app);
    await signIn();
    expect(await screen.findByText('비밀번호가 맞지 않습니다. (남은 시도 4회)')).toBeTruthy();
    expect(screen.queryByText('앱 내용')).toBeNull();
    expect(prepare).not.toHaveBeenCalled();
    api.authLogin.mockResolvedValue({ error: '5분 뒤에 다시 시도하세요.', waitSeconds: 300 });
    type('비밀번호', PW);
    fireEvent.click(screen.getByRole('button', { name: '로그인' }));
    expect(await screen.findByText(/5:00|5분/)).toBeTruthy();
  });

  it('이메일 형식이 틀리면 main에 묻지 않는다', async () => {
    const api = setDesktop();
    render(app);
    await screen.findByLabelText('이메일');
    await enterEmail('not-mail');
    expect(await screen.findByText(/이메일 형식이 올바르지 않습니다/)).toBeTruthy();
    expect(api.authLookup).not.toHaveBeenCalled();
  });

  it('등록되지 않은 이메일은 [가입하기]: 규칙을 다 채워야 단추가 켜지고, 신청하면 승인 대기 안내가 나온다', async () => {
    const api = setDesktop({ lookup: { state: 'unknown', isDefaultAdmin: false } });
    render(app);
    await screen.findByLabelText('이메일');
    await enterEmail('new@b.c');
    await screen.findByRole('heading', { name: '가입하기' });
    const send = screen.getByRole('button', { name: '가입 신청' }) as HTMLButtonElement;
    type('새 비밀번호', 'password1');
    type('새 비밀번호 확인', 'password1');
    expect(send.disabled).toBe(true); // 특수문자 없음
    type('새 비밀번호', PW);
    type('새 비밀번호 확인', PW);
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    expect(await screen.findByRole('heading', { name: '가입 신청을 보냈습니다' })).toBeTruthy();
    expect(api.authSignUp).toHaveBeenCalledWith({ email: 'new@b.c', password: PW });
  });

  it('비밀번호가 없는 계정(예전 구글 계정)은 비밀번호를 만든 뒤 다시 로그인한다', async () => {
    const api = setDesktop({ lookup: { state: 'noPassword', isDefaultAdmin: false } });
    render(app);
    await screen.findByLabelText('이메일');
    await enterEmail();
    await screen.findByRole('heading', { name: '비밀번호 만들기' });
    type('새 비밀번호', PW);
    type('새 비밀번호 확인', PW);
    fireEvent.click(screen.getByRole('button', { name: '비밀번호 만들기' }));
    await screen.findByRole('heading', { name: '비밀번호를 만들었습니다' });
    expect(api.authCreatePassword).toHaveBeenCalledWith({ email: 'a@b.c', password: PW });
    expect(api.authLogin).not.toHaveBeenCalled(); // 만들어도 바로 로그인하지 않음
    fireEvent.click(screen.getByRole('button', { name: '로그인하러 가기' }));
    expect(await screen.findByRole('heading', { name: '비밀번호 입력' })).toBeTruthy();
  });

  it('본인 확인이 필요한 계정은 [이메일로 본인 확인]을 마쳐야 비밀번호 칸이 나오고, 실패하면 사유를 보여 준다', async () => {
    const api = setDesktop({ lookup: { state: 'noPassword', isDefaultAdmin: false, emailCheck: true } as Lookup });
    api.authVerifyEmail.mockResolvedValueOnce({ error: '본인 확인 창을 닫았습니다.' });
    render(app);
    await screen.findByLabelText('이메일');
    await enterEmail();
    await screen.findByRole('heading', { name: '이메일 본인 확인' });
    expect(screen.queryByLabelText('새 비밀번호')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '이메일로 본인 확인' }));
    expect(await screen.findByText('본인 확인 창을 닫았습니다.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '이메일로 본인 확인' }));
    await screen.findByRole('heading', { name: '비밀번호 만들기' });
    expect(api.authVerifyEmail).toHaveBeenCalledWith('a@b.c');
    type('새 비밀번호', PW);
    type('새 비밀번호 확인', PW);
    fireEvent.click(screen.getByRole('button', { name: '비밀번호 만들기' }));
    await waitFor(() => expect(api.authCreatePassword).toHaveBeenCalledWith({ email: 'a@b.c', password: PW }));
  });

  it('승인 대기 중인 이메일은 안내만 보여 준다', async () => {
    setDesktop({ lookup: { state: 'pending', isDefaultAdmin: false } });
    render(app);
    await screen.findByLabelText('이메일');
    await enterEmail();
    expect(await screen.findByRole('heading', { name: '승인을 기다리고 있습니다' })).toBeTruthy();
    expect(screen.queryByLabelText('비밀번호')).toBeNull();
  });

  it('누구나 [비밀번호 재설정] → 이메일 본인 확인 뒤 새 비밀번호를 정하고, 다시 로그인한다', async () => {
    for (const isDefaultAdmin of [false, true]) {
      const api = setDesktop({ lookup: { state: 'active', isDefaultAdmin } });
      render(app);
      await screen.findByLabelText('이메일');
      await enterEmail();
      fireEvent.click(await screen.findByRole('button', { name: '비밀번호 재설정' }));
      await screen.findByRole('heading', { name: '이메일 본인 확인' });
      expect(screen.queryByLabelText('새 비밀번호')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: '이메일로 본인 확인' }));
      await screen.findByRole('heading', { name: '비밀번호 재설정' });
      type('새 비밀번호', PW);
      type('새 비밀번호 확인', PW);
      fireEvent.click(screen.getByRole('button', { name: '재설정' }));
      await screen.findByRole('heading', { name: '비밀번호를 만들었습니다' });
      expect(api.authVerifyEmail).toHaveBeenCalledWith('a@b.c');
      expect(api.authRecover).toHaveBeenCalledWith({ email: 'a@b.c', password: PW });
      cleanup();
    }
  });

  it('본인 확인이 지나 재설정이 거절되면 다시 확인하는 화면으로 돌아간다', async () => {
    const api = setDesktop({ lookup: { state: 'active', isDefaultAdmin: false } });
    api.authRecover.mockResolvedValueOnce({ error: '이메일 본인 확인을 먼저 하세요.' });
    render(app);
    await screen.findByLabelText('이메일');
    await enterEmail();
    fireEvent.click(await screen.findByRole('button', { name: '비밀번호 재설정' }));
    fireEvent.click(await screen.findByRole('button', { name: '이메일로 본인 확인' }));
    await screen.findByRole('heading', { name: '비밀번호 재설정' });
    type('새 비밀번호', PW);
    type('새 비밀번호 확인', PW);
    fireEvent.click(screen.getByRole('button', { name: '재설정' }));
    await screen.findByRole('heading', { name: '이메일 본인 확인' });
    expect(screen.getByText('이메일 본인 확인을 먼저 하세요.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '이메일로 본인 확인' }));
    await screen.findByRole('heading', { name: '비밀번호 재설정' });
    expect(api.authVerifyEmail).toHaveBeenCalledTimes(2);
  });

  it('재설정 중 본인 확인 화면에서 [로그인으로 돌아가기]', async () => {
    setDesktop({ lookup: { state: 'active', isDefaultAdmin: false } });
    render(app);
    await screen.findByLabelText('이메일');
    await enterEmail();
    fireEvent.click(await screen.findByRole('button', { name: '비밀번호 재설정' }));
    fireEvent.click(await screen.findByRole('button', { name: '로그인으로 돌아가기' }));
    expect(await screen.findByRole('heading', { name: '비밀번호 입력' })).toBeTruthy();
  });

  it('데이터 준비가 실패하면 사유와 [다시 시도]를 보여 주고, 다시 시도해 성공하면 앱을 연다', async () => {
    setDesktop({ email: 'a@b.c' });
    prepare.mockResolvedValueOnce({ ok: false, keyLost: false, error: '암호화하기 전 백업에 실패했습니다: 디스크 가득' });
    render(app);
    expect((await screen.findByRole('alert')).textContent).toContain('디스크 가득');
    expect(screen.queryByText('앱 내용')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByText('앱 내용')).toBeTruthy();
    expect(prepare).toHaveBeenCalledTimes(2);
  });

  it('열쇠를 잃었을 때 이 PC에서 열리는 자동 백업이 있으면 그 날짜를, 없으면 수동 백업을 안내한다', async () => {
    const api = setDesktop({ email: 'a@b.c' });
    api.listAutoBackups.mockResolvedValue([{ path: 'auto:a', name: 'backup_20261202_120000.slbk' }, { path: 'auto:b', name: 'backup_20261201_120000.slbk' }]);
    prepare.mockResolvedValueOnce({ ok: false, keyLost: true, error: '풀 수 없음' });
    const { unmount } = render(app);
    expect(await screen.findByText(/열 수 있는 자동 백업이 있습니다\(2026-12-01 12:00:00\)/)).toBeTruthy();
    unmount();
    setDesktop({ email: 'a@b.c' });
    prepare.mockResolvedValueOnce({ ok: false, keyLost: true, error: '풀 수 없음' });
    render(app);
    expect(await screen.findByText(/열 수 있는 자동 백업이 없습니다/)).toBeTruthy();
    cleanup();
    setDesktop({ email: 'a@b.c' }).listAutoBackups.mockRejectedValue(new Error('EPERM'));
    prepare.mockResolvedValueOnce({ ok: false, keyLost: true, error: '풀 수 없음' });
    render(app);
    expect(await screen.findByText(/확인하지 못했습니다/)).toBeTruthy();
  });

  it('열쇠를 잃었으면 안내하고, 두 번 확인한 뒤에만 모두 지우고 새로 시작한다', async () => {
    setDesktop({ email: 'a@b.c' });
    prepare.mockResolvedValueOnce({ ok: false, keyLost: true, error: '데이터 열쇠를 풀 수 없습니다' });
    render(app);
    expect((await screen.findByRole('alert')).textContent).toContain('데이터 열쇠를 풀 수 없습니다');
    expect(restart).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '새로 시작…' }));
    expect(restart).not.toHaveBeenCalled(); // 첫 클릭은 확인 문구만
    expect(screen.getByText(/되돌릴 수 없습니다/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '돌아가기' }));
    expect(screen.queryByText(/되돌릴 수 없습니다/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '새로 시작…' }));
    fireEvent.click(screen.getByRole('button', { name: '모두 지우고 새로 시작' }));
    expect(await screen.findByText('앱 내용')).toBeTruthy();
    expect(restart).toHaveBeenCalledTimes(1);
    expect(restart.mock.calls[0][1]).toBe('admin'); // 관리자 역할로 호출
  });

  it('열쇠를 잃었어도 관리자가 아니면 [새로 시작]을 보여 주지 않고 관리자에게 문의하라고 안내한다', async () => {
    const api = setDesktop({ email: 'a@b.c' });
    api.authStatus.mockResolvedValue({ email: 'a@b.c', role: 'finance' as never, locked: false, hasPin: false });
    prepare.mockResolvedValueOnce({ ok: false, keyLost: true, error: '데이터 열쇠를 풀 수 없습니다' });
    render(app);
    await screen.findByRole('alert');
    expect(screen.queryByRole('button', { name: /새로 시작/ })).toBeNull();
    expect(screen.getByText(/관리자만 할 수 있습니다/)).toBeTruthy();
  });

  it('앱이 열리기 전에 창을 닫으면 백업할 것이 없다고 답하고, 앱이 열리면 이 처리기를 뺀다', async () => {
    const api = setDesktop();
    const off = vi.fn();
    api.onBackupRequest.mockReturnValue(off);
    render(app);
    await screen.findByLabelText('이메일');
    const handler = api.onBackupRequest.mock.calls[0][0];
    expect(await handler()).toBeNull();
    await signIn();
    await screen.findByText('앱 내용');
    expect(off).toHaveBeenCalled();
  });
});
