// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmFooter } from './ConfirmFooter';

describe('ConfirmFooter', () => {
  it('[확인]의 작업이 끝나기 전에 다시 누르면 무시하고, 끝나면 다시 누를 수 있다(연도 잠금처럼 작업 뒤에 창을 닫는 경우)', async () => {
    let finish = () => {};
    const onConfirm = vi.fn(() => new Promise<void>((r) => (finish = r)));
    render(<ConfirmFooter onCancel={() => {}} onConfirm={onConfirm} confirmLabel="잠그기" />);
    const ok = screen.getByRole('button', { name: '잠그기' });
    fireEvent.click(ok);
    fireEvent.click(ok);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    fireEvent.click(ok);
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });
});
