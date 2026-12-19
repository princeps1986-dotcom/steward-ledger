// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../../../contexts/AppProviders';
import { DEFAULT_SETTINGS } from '../../../contexts/types';
import { hasUnsavedChanges } from '../../../hooks/unsavedChanges';
import { KEYS } from '../../../services/storage/keys';
import { resetStorage, kvPut, kvGet, testStore } from '../../../services/storage/testLedger';
import { SettingsPage } from '../settings/SettingsPage';
import { OfferingsPage } from './OfferingsPage';

const renderPage = (ui: React.ReactElement) => render(<AppProviders>{ui}</AppProviders>);
const input = () => screen.getByLabelText(/이 금액 초과 시 확인창/) as HTMLInputElement;
// 교회 정보 구역에도 [저장]·[입력 취소]가 있어, 큰 금액 기준 구역 안에서만 찾습니다.
const box = () => within(input().closest('section')!);
const saved = async () => ((kvGet(KEYS.settings)) as { largeAmountThreshold?: number } | undefined)?.largeAmountThreshold;

beforeEach(async () => {
  resetStorage();
});
afterEach(cleanup);

describe('헌금 종류 화면의 큰 금액 확인 기준', () => {
  it('맨 위에 기본값이 보이고, 바꾸기 전에는 저장 단추가 꺼져 있다', async () => {
    renderPage(<OfferingsPage />);
    expect(input().value).toBe('10,000,000');
    expect((box().getByRole('button', { name: '저장' }) as HTMLButtonElement).disabled).toBe(true);
    const top = screen.getAllByRole('heading', { level: 3 })[0];
    expect(top.textContent).toContain('큰 금액 확인 기준');
  });

  it('예전 버전이 저장한 10원 단위가 아닌 기준(999,999)도 손대지 않으면 저장하지 않은 변경으로 보지 않는다', async () => {
    kvPut(KEYS.settings, { ...DEFAULT_SETTINGS, largeAmountThreshold: 999_999 });
    renderPage(<OfferingsPage />);
    await waitFor(() => expect(input().value).toBe('999,999'));
    expect((box().getByRole('button', { name: '저장' }) as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(hasUnsavedChanges()).toBe(false)); // 메뉴를 옮기거나 앱을 닫을 때 묻지 않음(표시는 화면보다 한 박자 늦게 지워짐)
  });

  it('값을 바꾸고 [저장]을 누르면 설정에 반영되고, [입력 취소]는 되돌린다', async () => {
    renderPage(<OfferingsPage />);
    fireEvent.change(input(), { target: { value: '5000000' } });
    expect(screen.getByText('저장하지 않은 변경이 있습니다.')).toBeTruthy();
    fireEvent.click(box().getByRole('button', { name: '입력 취소' }));
    expect(input().value).toBe('10,000,000');
    fireEvent.change(input(), { target: { value: '5000000' } });
    fireEvent.click(box().getByRole('button', { name: '저장' }));
    await waitFor(async () => expect(await saved()).toBe(5_000_000));
    expect(input().value).toBe('5,000,000');
    expect(await screen.findByText('큰 금액 확인 기준을 저장했습니다.')).toBeTruthy();
    // 다시 고치기 시작하면 저장 안내는 사라진다
    fireEvent.change(input(), { target: { value: '6000000' } });
    expect(screen.queryByText('큰 금액 확인 기준을 저장했습니다.')).toBeNull();
  });

  it('저장소 오류로 저장이 실패하면 한글 오류를 보여 주고, [입력 취소]를 누르면 안내가 사라진다', async () => {
    const put = vi.spyOn(testStore, 'commit').mockImplementationOnce(() => {
      throw Object.assign(new Error('disk full'), { code: 'SQLITE_FULL' });
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    renderPage(<OfferingsPage />);
    fireEvent.change(input(), { target: { value: '5000000' } });
    fireEvent.click(box().getByRole('button', { name: '저장' }));
    expect(await screen.findByText('저장하지 못했습니다. 잠시 뒤 다시 시도하세요.')).toBeTruthy();
    expect(await saved()).toBeUndefined();
    fireEvent.click(box().getByRole('button', { name: '입력 취소' }));
    expect(screen.queryByText('저장하지 못했습니다. 잠시 뒤 다시 시도하세요.')).toBeNull();
    put.mockRestore();
    log.mockRestore();
  });

  it('비워서 저장하면 오류를 보여 주고 값은 바뀌지 않는다', async () => {
    renderPage(<OfferingsPage />);
    fireEvent.change(input(), { target: { value: '' } });
    fireEvent.click(box().getByRole('button', { name: '저장' }));
    expect(await screen.findByText('큰 금액 확인 기준을 입력하세요.')).toBeTruthy();
    expect(await saved()).toBeUndefined();
  });

  it('1원 단위로 저장하면 이유(10원 단위)를 보여 준다', async () => {
    renderPage(<OfferingsPage />);
    fireEvent.change(input(), { target: { value: '1000005' } });
    fireEvent.click(box().getByRole('button', { name: '저장' }));
    expect(await screen.findByText(/큰 금액 확인 기준: 금액은 10원 단위로/)).toBeTruthy();
    expect(await saved()).toBeUndefined();
  });

  it('교회 정보는 [저장]해야 설정에 들어가고, [입력 취소]는 되돌린다', async () => {
    renderPage(<OfferingsPage />);
    const church = within(screen.getByRole('heading', { name: /기부금영수증 교회 정보/ }).closest('section')!);
    const name = church.getByLabelText('단체명') as HTMLInputElement;
    expect((church.getByLabelText('기부금공제대상 공익법인등 근거법령') as HTMLInputElement).value).toContain('마목');
    fireEvent.change(name, { target: { value: '새빛교회' } });
    fireEvent.click(church.getByRole('button', { name: '입력 취소' }));
    expect(name.value).toBe('');
    fireEvent.change(name, { target: { value: '  새빛교회 ' } });
    fireEvent.click(church.getByRole('button', { name: '저장' }));
    await waitFor(async () => expect(((kvGet(KEYS.settings)) as { churchInfo?: { name: string } } | undefined)?.churchInfo?.name).toBe('새빛교회'));
    expect(await church.findByText('교회 정보를 저장했습니다.')).toBeTruthy();
  });

  it('설정 화면에는 더 이상 없다', async () => {
    renderPage(<SettingsPage />);
    expect(await screen.findByText('화면 테마')).toBeTruthy();
    expect(screen.queryByText(/큰 금액 확인 기준/)).toBeNull();
    expect(screen.queryByRole('button', { name: '설정 저장' })).toBeNull();
  });
});
