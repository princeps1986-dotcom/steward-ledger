// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../../../contexts/AppProviders';
import type { Donation } from '../../../contexts/types';
import type { ReportFilters } from '../../../hooks/useReportFilters';
import type { usePersonalReport } from '../../../hooks/usePersonalReport';
import type { DesktopApi } from '../../../services/desktopBridge';
import { db } from '../../../services/storage/db';
import { ReceiptModal } from './ReceiptModal';

const donation = { id: 'd1', memberId: 'm1', donorDisplayName: '김철수', offeringTypeId: 't1', amount: 100_000, date: '2026-03-01' } as Donation;
const r = {
  mode: 'PERSON',
  loading: false,
  failed: false,
  donorName: '김철수',
  rows: [{ donation, typeName: '십일조', amountLabel: '100,000원' }],
  byType: [{ id: 't1', name: '십일조', amount: 100_000, count: 1, sort: 1 }],
} as unknown as ReturnType<typeof usePersonalReport>;
const f = { year: '2026', basis: 'CURRENT' } as unknown as ReportFilters;

beforeEach(async () => {
  await db.kv.clear();
});
afterEach(() => {
  cleanup();
  delete window.desktop;
});

const renderModal = (onClose: () => void, donorName = '김철수') =>
  render(
    <AppProviders>
      <ReceiptModal r={{ ...r, donorName }} f={f} onClose={onClose} />
    </AppProviders>,
  );

// 교회 정보가 비어 있으므로 [PDF 저장] → 확인창 [빈칸으로 인쇄]로 저장합니다. [PDF 저장]은 PC 앱에서만 보이므로 desktop을 먼저 둡니다.
async function printWith(savePdf: () => Promise<boolean>, donorName = '김철수', fileName = '기부금영수증_2026_김철수.pdf') {
  const onClose = vi.fn();
  window.desktop = { savePdf: vi.fn(savePdf) } as unknown as DesktopApi;
  renderModal(onClose, donorName);
  fireEvent.click(await screen.findByRole('button', { name: 'PDF 저장' }));
  fireEvent.click(await screen.findByRole('button', { name: '빈칸으로 인쇄(종이에 직접 적기)' }));
  await waitFor(() => expect(window.desktop!.savePdf).toHaveBeenCalledWith(fileName));
  return onClose;
}

describe('기부금영수증 발급 창', () => {
  it('PDF를 저장하면 창을 닫는다', async () => {
    const onClose = await printWith(async () => true);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('저장 창에서 취소하면 창을 그대로 둔다', async () => {
    const onClose = await printWith(async () => false);
    await waitFor(() => expect((screen.getByRole('button', { name: '닫기' }) as HTMLButtonElement).disabled).toBe(false));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('저장에 실패하면 오류를 보여 주고 창을 그대로 둔다', async () => {
    const onClose = await printWith(async () => {
      throw new Error('디스크 가득 참');
    });
    expect(await screen.findByText('PDF 저장 실패: 디스크 가득 참')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('파일 이름에 못 쓰는 문자는 _로 바꾼다', async () => {
    await printWith(async () => true, '김철수(집사/권사)', '기부금영수증_2026_김철수(집사_권사).pdf');
  });

  it('[인쇄]는 PDF를 저장하지 않고 인쇄하며, 인쇄가 끝났다는 알림을 받아야 창을 닫는다', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const onClose = vi.fn();
    window.desktop = { savePdf: vi.fn(async () => true) } as unknown as DesktopApi;
    renderModal(onClose);
    fireEvent.click(await screen.findByRole('button', { name: '인쇄' }));
    fireEvent.click(await screen.findByRole('button', { name: '빈칸으로 인쇄(종이에 직접 적기)' }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    expect(window.desktop!.savePdf).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled(); // 인쇄 창이 아직 열려 있음
    window.dispatchEvent(new Event('afterprint'));
    expect(onClose).toHaveBeenCalledTimes(1);
    print.mockRestore();
  });

  it('브라우저의 [PDF 저장]은 인쇄 창을 열고(대상에서 PDF로 저장), 인쇄가 끝나면 창을 닫는다', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const onClose = vi.fn();
    renderModal(onClose);
    expect(await screen.findByText(/인쇄 창의 대상\(프린터\)에서 'PDF로 저장'/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'PDF 저장' }));
    fireEvent.click(await screen.findByRole('button', { name: '빈칸으로 인쇄(종이에 직접 적기)' }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    window.dispatchEvent(new Event('afterprint'));
    expect(onClose).toHaveBeenCalledTimes(1);
    print.mockRestore();
  });
});
