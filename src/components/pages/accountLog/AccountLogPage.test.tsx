// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccountLogEntry, DesktopApi } from '../../../services/desktopBridge';
import { AccountLogPage } from './AccountLogPage';

function setLog(log: AccountLogEntry[]) {
  window.desktop = { usersLog: vi.fn(async () => ({ log, rebuiltAt: null })) } as unknown as DesktopApi;
}
afterEach(() => {
  cleanup();
  delete window.desktop;
});
const at = (i: number) => new Date(Date.UTC(2026, 10, 1) + i * 60_000).toISOString();

describe('계정 기록', () => {
  it('최근 것이 위에 오고 100건씩 쪽을 나눈다', async () => {
    setLog(Array.from({ length: 120 }, (_, i) => ({ at: at(i), who: 'me@b.c', text: `기록${i + 1}번`, kind: 'other' as const })));
    render(<AccountLogPage />);
    expect(await screen.findByText('기록120번')).toBeTruthy();
    expect(screen.getByText('기록21번')).toBeTruthy();
    expect(screen.queryByText('기록20번')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '다음 페이지' }));
    expect(screen.getByText('기록1번')).toBeTruthy();
    expect(screen.queryByText('기록120번')).toBeNull();
  });

  it('구분 칩과 검색으로 거르고, 구분이 없는 예전 기록은 내용으로 나눈다', async () => {
    setLog([
      { at: at(0), who: 'a@b.c', text: '로그인' }, // 예전 기록(구분 없음)
      { at: at(1), who: 'a@b.c', text: 'x@b.c 역할 변경(관리 → 열람)' },
      { at: at(2), who: 'new@b.c', text: '가입 신청', kind: 'signup' },
      { at: at(3), who: 'a@b.c', text: 'fin@b.c 비밀번호 초기화', kind: 'password' },
    ]);
    render(<AccountLogPage />);
    await screen.findByText('가입 신청');
    expect(screen.getByText('전체 4건')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '권한' }));
    expect(screen.getByText('x@b.c 역할 변경(관리 → 열람)')).toBeTruthy();
    expect(screen.queryByText('가입 신청')).toBeNull();
    expect(screen.getByText('조건에 맞는 1건 (전체 4건)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '전체' }));
    fireEvent.change(screen.getByLabelText('기록 찾기'), { target: { value: 'NEW@' } });
    expect(screen.getByText('new@').tagName).toBe('MARK'); // 찾은 글자 강조(대소문자 무시)
    expect(screen.queryByText('fin@b.c 비밀번호 초기화')).toBeNull();
    fireEvent.change(screen.getByLabelText('기록 찾기'), { target: { value: '없는말' } });
    expect(screen.getByText('찾는 기록이 없습니다.')).toBeTruthy();
  });
});
