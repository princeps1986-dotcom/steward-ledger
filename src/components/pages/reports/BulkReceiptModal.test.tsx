// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Donation, Member, OfferingType } from '../../../contexts/types';
import type { ReportFilters } from '../../../hooks/useReportFilters';
import type { DesktopApi } from '../../../services/desktopBridge';
import { BulkReceiptModal } from './BulkReceiptModal';

const member = (id: string, name: string, phoneLast4?: string) => ({ id, name, position: '', phoneLast4, isFamilyHead: false, isActive: true, createdAt: '', updatedAt: '' }) as Member;
// 2단계(대표자 합산) 시험용: 김철수가 대표자인 묶음에 이영희가 들어 있습니다.
const members = [
  { ...member('a', '김철수', '1234'), familyGroupId: 'a', isFamilyHead: true },
  { ...member('b', '이영희'), familyGroupId: 'a' },
  member('c', '박민수', '5555'),
];
const don = (memberId: string | null, amount: number) => ({ id: `${memberId}-${amount}`, memberId, donorDisplayName: '', offeringTypeId: 't1', amount, date: '2026-03-01' }) as Donation;

// 시험에서 성도·헌금을 덧붙일 수 있게 3월 내역을 배열로 둡니다(afterEach에서 처음 상태로 되돌림).
const march: Donation[] = [];
const march2025: Donation[] = [];
const resetData = () => {
  members.splice(3);
  march2025.splice(0);
  march.splice(0, march.length, don('a', 100), don('b', 50), don('c', 70), don(null, 999));
};
resetData();
// 2025년 내역 읽기를 시험에서 잠시 멈출 수 있게 합니다(불러오는 중 화면 확인용).
let hold2025: Promise<void> | null = null;
vi.mock('../../../services/storage/storageService', () => ({
  readMonth: async (ym: string) => {
    if (ym.startsWith('2025') && hold2025) await hold2025;
    return ym === '2026-03' ? march : ym === '2025-03' ? march2025 : [];
  },
}));
// 메모리에 올라온 달이 없는 상태: 모든 달을 저장소(위 readMonth 모의)에서 읽습니다.
vi.mock('../../../contexts/DonationContext', async () => {
  const { readMonth } = await import('../../../services/storage/storageService');
  return { useMonthReader: () => readMonth };
});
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

const f = { year: '2026', yearOptions: ['2026', '2025'] } as unknown as ReportFilters;

afterEach(() => {
  cleanup();
  resetData();
  delete window.desktop;
});

function setup(api: Partial<DesktopApi>) {
  window.desktop = { showInFolder: vi.fn(async () => true), ...api } as unknown as DesktopApi;
  render(<BulkReceiptModal f={f} onClose={() => undefined} />);
  return window.desktop;
}
// 처음에는 모두 해제되어 있으므로, 내역이 다 불러와진 뒤 [전체 선택]을 누릅니다.
const selectAll = async () => {
  await screen.findByRole('checkbox', { name: '김철수 발급' });
  fireEvent.click(screen.getByRole('button', { name: '전체 선택' }));
};
const typeLabel = () => screen.getByText(/십일조/, { selector: 'label' });
const savePdf = () => fireEvent.click(screen.getByRole('button', { name: '성도별 PDF 저장' }));

describe('기부금영수증 일괄 발급 창', () => {
  it('무명은 빼고 성도마다 이름_뒷4자리 폴더에 저장하고 결과를 알린다', async () => {
    const save = vi.fn(async (_b: string, _t: string, folder: string, file: string) => ({ path: `D:\\${folder}\\${file}` }));
    const d = setup({ receiptBaseInfo: async () => ({ label: 'C:\\Docs', onOneDrive: false }), receiptSavePdfTo: save });
    await selectAll();
    expect(await screen.findByText(/3명 · 합계/)).toBeTruthy();
    savePdf();
    expect(await screen.findByText('3건 저장')).toBeTruthy();
    expect(save.mock.calls).toEqual([
      ['documents', '2026_기부금_영수증', '김철수_1234', '기부금영수증_2026_1234_김철수.pdf'],
      ['documents', '2026_기부금_영수증', '박민수_5555', '기부금영수증_2026_5555_박민수.pdf'],
      ['documents', '2026_기부금_영수증', '이영희', '기부금영수증_2026_이영희.pdf'],
    ]);
    expect(d.showInFolder).toHaveBeenCalledWith('D:\\김철수_1234\\기부금영수증_2026_1234_김철수.pdf');
  });

  it('저장 위치를 확인하는 동안 두 번 눌러도 한 번만 저장한다(두 저장이 영수증 화면을 함께 쓰지 않게)', async () => {
    let release!: () => void;
    const held = new Promise<void>((ok) => (release = ok));
    const save = vi.fn(async () => ({ path: 'D:\\a.pdf' }));
    setup({ receiptBaseInfo: async () => (await held, { label: 'C:\\Docs', onOneDrive: false }), receiptSavePdfTo: save });
    await selectAll();
    savePdf();
    savePdf();
    release();
    expect(await screen.findByText('3건 저장')).toBeTruthy();
    expect(save).toHaveBeenCalledTimes(3);
  });

  it('체크를 푼 성도는 저장하지 않는다', async () => {
    const save = vi.fn(async () => ({ path: 'D:\\a.pdf' }));
    setup({ receiptBaseInfo: async () => ({ label: 'C:\\Docs', onOneDrive: false }), receiptSavePdfTo: save });
    await selectAll();
    fireEvent.click(screen.getByRole('checkbox', { name: '이영희 발급' }));
    savePdf();
    expect(await screen.findByText('2건 저장')).toBeTruthy();
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('문서 폴더가 OneDrive면 저장하지 않고, 고른 곳도 OneDrive면 다시 경고한다', async () => {
    const save = vi.fn(async () => ({ path: 'E:\\a.pdf' }));
    const pick = vi
      .fn()
      .mockResolvedValueOnce({ token: 'pick:1', label: 'C:\\OneDrive\\x', onOneDrive: true })
      .mockResolvedValueOnce({ token: 'pick:2', label: 'E:\\영수증', onOneDrive: false });
    setup({ receiptBaseInfo: async () => ({ label: 'C:\\OneDrive\\문서', onOneDrive: true }), receiptPickBase: pick, receiptSavePdfTo: save });
    await selectAll();
    await screen.findByText(/3명 · 합계/);
    savePdf();
    expect(await screen.findByText('C:\\OneDrive\\문서')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /그래도/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '다른 위치 고르기' }));
    expect(await screen.findByText('C:\\OneDrive\\x')).toBeTruthy();
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '다른 위치 고르기' }));
    expect(await screen.findByText('3건 저장')).toBeTruthy();
    expect(save.mock.calls.every((c) => (c as unknown[])[0] === 'pick:2')).toBe(true);
  });

  it('첫 파일부터 실패하면 나머지를 시도하지 않는다', async () => {
    const save = vi.fn(async () => ({ error: '이 작업을 할 권한이 없습니다.' }));
    setup({ receiptBaseInfo: async () => ({ label: 'C:\\Docs', onOneDrive: false }), receiptSavePdfTo: save });
    await selectAll();
    await screen.findByText(/3명 · 합계/);
    savePdf();
    expect(await screen.findByText('0건 저장, 1건 실패')).toBeTruthy();
    expect(save).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByText(/김철수\(1234\): 이 작업을 할 권한이 없습니다/)).toBeTruthy());
  });

  it('인쇄: 영수증을 그린 뒤 인쇄하고, 인쇄가 끝났다는 알림을 받아야 지운다', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    setup({});
    await selectAll();
    await screen.findByText(/3명 · 합계/);
    // 두 번 눌러도 인쇄 창은 한 번만 엽니다.
    fireEvent.click(screen.getByRole('button', { name: '인쇄' }));
    fireEvent.click(screen.getByRole('button', { name: '인쇄' }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    await new Promise((ok) => setTimeout(ok, 50));
    expect(print).toHaveBeenCalledTimes(1);
    // window.print()가 바로 돌아와도(인쇄 창이 아직 열려 있어도) 영수증은 남아 있어야 합니다.
    expect(document.querySelectorAll('.receipt-print')).toHaveLength(3);
    window.dispatchEvent(new Event('afterprint'));
    await waitFor(() => expect(document.querySelectorAll('.receipt-print')).toHaveLength(0));
    print.mockRestore();
  });

  it('대표자 합산: 묶음은 대표자 명의 한 장, 확인란을 체크해야 저장되고 체크를 바꾸면 확인이 풀린다', async () => {
    const save = vi.fn(async (..._args: string[]) => ({ path: 'D:\\a.pdf' }));
    setup({ receiptBaseInfo: async () => ({ label: 'C:\\Docs', onOneDrive: false }), receiptSavePdfTo: save });
    await selectAll();
    await screen.findByText(/3명 · 합계/);
    fireEvent.click(screen.getByRole('button', { name: '대표자 합산' }));
    await selectAll(); // 기준을 바꾸면 체크가 처음 상태(모두 해제)로 돌아갑니다.
    expect(await screen.findByText(/2명 · 합계/)).toBeTruthy();
    expect(screen.getByText('합산 2명')).toBeTruthy();
    const pdf = () => screen.getByRole('button', { name: '성도별 PDF 저장' }) as HTMLButtonElement;
    expect(pdf().disabled).toBe(true);
    const confirm = screen.getByRole('checkbox', { name: /합산되는 1개 묶음/ });
    fireEvent.click(confirm);
    expect(pdf().disabled).toBe(false);
    // 대상 체크를 바꾸면 다시 확인해야 합니다.
    fireEvent.click(screen.getByRole('checkbox', { name: '박민수 발급' }));
    expect(pdf().disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /합산되는 1개 묶음/ }));
    savePdf();
    expect(await screen.findByText('1건 저장')).toBeTruthy();
    expect(save.mock.calls).toEqual([['documents', '2026_기부금_영수증', '김철수_1234', '기부금영수증_2026_1234_김철수.pdf']]);
  });

  it('대표자 합산: 연도를 바꾸면 같은 묶음을 골라도 다시 확인해야 한다', async () => {
    march2025.push(don('a', 10), don('b', 20));
    setup({});
    await screen.findByRole('checkbox', { name: '김철수 발급' });
    fireEvent.click(screen.getByRole('button', { name: '대표자 합산' }));
    const confirm = () => screen.getByRole('checkbox', { name: /합산되는 1개 묶음/ }) as HTMLInputElement;
    fireEvent.click(screen.getByRole('checkbox', { name: '김철수 발급' }));
    fireEvent.click(confirm());
    expect(confirm().checked).toBe(true);
    fireEvent.change(screen.getByRole('combobox', { name: '발급 연도' }), { target: { value: '2025' } });
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: '박민수 발급' })).toBeNull()); // 2025년 목록으로 바뀜
    fireEvent.click(screen.getByRole('checkbox', { name: '김철수 발급' }));
    expect(confirm().checked).toBe(false);
  });

  it('처음에는 아무도 고르지 않고, 헌금 종류 옆 금액은 체크한 사람들만의 합계다', async () => {
    setup({});
    await screen.findByRole('checkbox', { name: '김철수 발급' });
    expect(screen.getByText(/0명 · 합계/)).toBeTruthy();
    expect((screen.getByRole('button', { name: '성도별 PDF 저장' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('발급할 성도를 체크하세요.')).toBeTruthy();
    expect(typeLabel().textContent).toContain('0원');
    fireEvent.click(screen.getByRole('checkbox', { name: '박민수 발급' }));
    expect(typeLabel().textContent).toContain('70원');
    fireEvent.click(screen.getByRole('checkbox', { name: '김철수 발급' }));
    expect(typeLabel().textContent).toContain('170원');
  });

  it('뒷자리 없는 동명이인은 등록일 폴더에 저장해, 따로·나중에 발급해도 섞이지 않는다', async () => {
    members.push({ ...member('d', '최민수'), registeredAt: '2024-03-01' }, { ...member('e', '최민수'), registeredAt: '2025-05-05' });
    march.push(don('d', 10), don('e', 20));
    const save = vi.fn(async (..._args: string[]) => ({ path: 'D:\\a.pdf' }));
    setup({ receiptBaseInfo: async () => ({ label: 'C:\\Docs', onOneDrive: false }), receiptSavePdfTo: save });
    await screen.findByRole('checkbox', { name: '김철수 발급' });
    // 목록은 이름 → 성도 id 순이라 두 번째 최민수가 e입니다. e만 체크해 저장합니다.
    fireEvent.click(screen.getAllByRole('checkbox', { name: '최민수 발급' })[1]);
    savePdf();
    expect(await screen.findByText('1건 저장')).toBeTruthy();
    expect(save.mock.calls[0][2]).toBe('최민수_2025-05-05');
  });

  it('등록일로도 못 나누는 동명이인은, 앞사람이 합계 0원으로 빠져도 뒷사람이 _2 폴더를 그대로 쓴다', async () => {
    members.push(member('d', '최민수'), member('e', '최민수'));
    march.push(don('d', 0), don('e', 20));
    const save = vi.fn(async (..._args: string[]) => ({ path: 'D:\\a.pdf' }));
    setup({ receiptBaseInfo: async () => ({ label: 'C:\\Docs', onOneDrive: false }), receiptSavePdfTo: save });
    // d는 0원이라 목록에서 빠지고 e만 보입니다. 걸러 내기 전 순서(d → e)로 번호를 정하므로 e는 _2입니다.
    fireEvent.click(await screen.findByRole('checkbox', { name: '최민수 발급' }));
    savePdf();
    expect(await screen.findByText('1건 저장')).toBeTruthy();
    expect(save.mock.calls[0][2]).toBe('최민수_2');
  });

  it('창 안에서 발급 연도를 바꾸면 그 해 내역을 다시 읽고 체크를 푼다', async () => {
    setup({});
    await selectAll();
    expect(await screen.findByText(/3명 · 합계/)).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: '발급 연도' }), { target: { value: '2025' } });
    expect(await screen.findByText('발급할 성도가 없습니다.')).toBeTruthy(); // 2025년에는 내역이 없음
    expect(screen.getByText(/기부금영수증 일괄 발급 · 2025년/)).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: '발급 연도' }), { target: { value: '2026' } });
    await screen.findByRole('checkbox', { name: '김철수 발급' });
    expect(screen.getByText(/0명 · 합계/)).toBeTruthy();
  });

  it('연도를 바꾸는 동안 앞 목록을 그대로(흐리게) 두고 불러오는 중을 보이며, 다 읽으면 바꾼다', async () => {
    let release = () => undefined as void;
    hold2025 = new Promise<void>((ok) => (release = ok));
    try {
      setup({});
      await screen.findByRole('checkbox', { name: '김철수 발급' });
      fireEvent.change(screen.getByRole('combobox', { name: '발급 연도' }), { target: { value: '2025' } });
      expect(await screen.findByText('2025년 내역을 불러오는 중…')).toBeTruthy();
      expect(screen.getByRole('checkbox', { name: '김철수 발급' })).toBeTruthy(); // 목록이 비지 않아 창 크기가 그대로
      expect(screen.getByRole('button', { name: '전체 선택' }).matches(':disabled')).toBe(true); // 막힌 fieldset 안
      release();
      expect(await screen.findByText('발급할 성도가 없습니다.')).toBeTruthy();
      expect(screen.queryByText('2025년 내역을 불러오는 중…')).toBeNull();
    } finally {
      hold2025 = null;
    }
  });

  it('브라우저에도 [성도별 PDF 저장] 단추가 있고, 누르면 PC 앱 전용이라는 안내와 인쇄 창으로 PDF 만드는 방법을 알린다', async () => {
    render(<BulkReceiptModal f={f} onClose={() => undefined} />); // window.desktop 없음 = 브라우저
    await selectAll();
    savePdf();
    expect(await screen.findByText(/성도별 PDF 저장은 PC 앱에서만 됩니다/)).toBeTruthy();
  });
});
