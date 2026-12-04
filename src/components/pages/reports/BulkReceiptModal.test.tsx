// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Donation, Member, OfferingType } from '../../../contexts/types';
import type { ReportFilters } from '../../../hooks/useReportFilters';
import type { DesktopApi } from '../../../services/desktopBridge';
import { BulkReceiptModal } from './BulkReceiptModal';

const member = (id: string, name: string, phoneLast4?: string) => ({ id, name, position: '', phoneLast4, isFamilyHead: false, isActive: true, createdAt: '', updatedAt: '' }) as Member;
const members = [member('a', '김철수', '1234'), member('b', '이영희')];
const don = (memberId: string | null, amount: number) => ({ id: `${memberId}-${amount}`, memberId, donorDisplayName: '', offeringTypeId: 't1', amount, date: '2026-03-01' }) as Donation;

vi.mock('../../../services/storage/storageService', () => ({
  readMonth: async (ym: string) => (ym === '2026-03' ? [don('a', 100), don('b', 50), don(null, 999)] : []),
}));
vi.mock('../../../contexts/MemberContext', () => ({
  useMembers: () => members,
  useMemberById: () => new Map(members.map((m) => [m.id, m])),
}));
vi.mock('../../../contexts/OfferingTypeContext', () => ({
  useOfferingTypeById: () => new Map([['t1', { id: 't1', name: '십일조', sortOrder: 1 } as OfferingType]]),
}));
// 교회 정보를 모두 채워 빈칸 확인창 없이 진행합니다.
vi.mock('../../../contexts/SettingsContext', () => ({
  useSettings: () => ({ lockedYears: ['2026'], churchInfo: { name: '교회', address: '주소', registrationNo: '1', legalBasis: '법', pastorName: '목사', sealImage: 'x', pastorSealImage: 'y' } }),
}));

const f = { year: '2026' } as unknown as ReportFilters;

afterEach(() => {
  cleanup();
  delete window.desktop;
});

function setup(api: Partial<DesktopApi>) {
  window.desktop = { showInFolder: vi.fn(async () => true), ...api } as unknown as DesktopApi;
  render(<BulkReceiptModal f={f} onClose={() => undefined} />);
  return window.desktop;
}
const savePdf = () => fireEvent.click(screen.getByRole('button', { name: '성도별 PDF 저장' }));

describe('기부금영수증 일괄 발급 창', () => {
  it('무명은 빼고 성도마다 이름_뒷4자리 폴더에 저장하고 결과를 알린다', async () => {
    const save = vi.fn(async (_b: string, _t: string, folder: string, file: string) => ({ path: `D:\\${folder}\\${file}` }));
    const d = setup({ receiptBaseInfo: async () => ({ label: 'C:\\Docs', onOneDrive: false }), receiptSavePdfTo: save });
    expect(await screen.findByText(/2명 · 합계/)).toBeTruthy();
    savePdf();
    expect(await screen.findByText('2건 저장')).toBeTruthy();
    expect(save.mock.calls).toEqual([
      ['documents', '2026_기부금_영수증', '김철수_1234', '기부금영수증_2026_1234_김철수.pdf'],
      ['documents', '2026_기부금_영수증', '이영희', '기부금영수증_2026_이영희.pdf'],
    ]);
    expect(d.showInFolder).toHaveBeenCalledWith('D:\\김철수_1234\\기부금영수증_2026_1234_김철수.pdf');
  });

  it('체크를 푼 성도는 저장하지 않는다', async () => {
    const save = vi.fn(async () => ({ path: 'D:\\a.pdf' }));
    setup({ receiptBaseInfo: async () => ({ label: 'C:\\Docs', onOneDrive: false }), receiptSavePdfTo: save });
    fireEvent.click(await screen.findByRole('checkbox', { name: '이영희 발급' }));
    savePdf();
    expect(await screen.findByText('1건 저장')).toBeTruthy();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('문서 폴더가 OneDrive면 저장하지 않고, 고른 곳도 OneDrive면 다시 경고한다', async () => {
    const save = vi.fn(async () => ({ path: 'E:\\a.pdf' }));
    const pick = vi
      .fn()
      .mockResolvedValueOnce({ token: 'pick:1', label: 'C:\\OneDrive\\x', onOneDrive: true })
      .mockResolvedValueOnce({ token: 'pick:2', label: 'E:\\영수증', onOneDrive: false });
    setup({ receiptBaseInfo: async () => ({ label: 'C:\\OneDrive\\문서', onOneDrive: true }), receiptPickBase: pick, receiptSavePdfTo: save });
    await screen.findByText(/2명 · 합계/);
    savePdf();
    expect(await screen.findByText('C:\\OneDrive\\문서')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /그래도/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '다른 위치 고르기' }));
    expect(await screen.findByText('C:\\OneDrive\\x')).toBeTruthy();
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '다른 위치 고르기' }));
    expect(await screen.findByText('2건 저장')).toBeTruthy();
    expect(save.mock.calls.every((c) => (c as unknown[])[0] === 'pick:2')).toBe(true);
  });

  it('첫 파일부터 실패하면 나머지를 시도하지 않는다', async () => {
    const save = vi.fn(async () => ({ error: '이 작업을 할 권한이 없습니다.' }));
    setup({ receiptBaseInfo: async () => ({ label: 'C:\\Docs', onOneDrive: false }), receiptSavePdfTo: save });
    await screen.findByText(/2명 · 합계/);
    savePdf();
    expect(await screen.findByText('0건 저장, 1건 실패')).toBeTruthy();
    expect(save).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByText(/김철수\(1234\): 이 작업을 할 권한이 없습니다/)).toBeTruthy());
  });
});
