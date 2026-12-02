// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../contexts/types';
import { notesSince, whatsNewAction, WhatsNewList } from './WhatsNewModal';

afterEach(cleanup);

describe('whatsNewAction', () => {
  const notes = ['바뀐 점'];
  it('이전 버전을 본 사용자는 새 버전 첫 실행에 한 번 보여 주고, 확인 뒤에는 다시 띄우지 않습니다', () => {
    expect(whatsNewAction({ ...DEFAULT_SETTINGS, seenVersion: '1.0.0' }, '1.1.0', notes)).toBe('show');
    expect(whatsNewAction({ ...DEFAULT_SETTINGS, seenVersion: '1.1.0' }, '1.1.0', notes)).toBe('none');
  });
  it('기록이 없던 옛 버전 사용자도 백업 기록이 있으면 보여 줍니다', () => {
    expect(whatsNewAction({ ...DEFAULT_SETTINGS, lastCloseBackupAt: '2026-11-01T00:00:00Z' }, '1.1.0', notes)).toBe('show');
  });
  it('새로 설치했거나 이 버전의 변경 내역이 없으면 창 없이 기록만 합니다', () => {
    expect(whatsNewAction(DEFAULT_SETTINGS, '1.1.0', notes)).toBe('record');
    expect(whatsNewAction({ ...DEFAULT_SETTINGS, seenVersion: '1.0.0' }, '1.1.0', undefined)).toBe('record');
  });
});

describe('notesSince', () => {
  const log = { '1.3.1': ['작은 수정'], '1.3.0': ['★영수증', '고친 것'], '1.2.3': ['옛 항목'], '1.10.0': ['미래'], '1.9.0': ['구'] };
  it('건너뛴 버전의 항목까지 최신순으로 모으고, ★ 항목은 주요 변경으로 나눕니다', () => {
    expect(notesSince(log, '1.2.3', '1.3.1')).toEqual({ major: ['영수증'], others: ['작은 수정', '고친 것'] });
  });
  it('바로 앞 버전을 이미 봤으면 이번 버전 항목만', () => {
    expect(notesSince(log, '1.3.0', '1.3.1')).toEqual({ major: [], others: ['작은 수정'] });
  });
  it('본 버전 기록이 없으면 이번 버전 항목만', () => {
    expect(notesSince(log, undefined, '1.3.0')).toEqual({ major: ['영수증'], others: ['고친 것'] });
  });
  it('버전은 숫자로 비교합니다(1.10.0 > 1.9.0)', () => {
    expect(notesSince(log, '1.9.0', '1.10.0').others).toEqual(['미래']);
  });
});

describe('WhatsNewList', () => {
  it('주요 변경을 제목과 함께 위에 보여 주고 ★는 보이지 않습니다', () => {
    const { container } = render(<WhatsNewList {...notesSince({ '1.3.0': ['★영수증 발급', '고친 것'] }, undefined, '1.3.0')} />);
    expect(screen.getByRole('heading', { name: '주요 변경' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: '그 밖의 변경' })).toBeTruthy();
    expect(screen.getByText('영수증 발급')).toBeTruthy();
    expect(container.textContent).not.toContain('★');
  });
  it('주요 항목이 없으면 예전처럼 목록만', () => {
    render(<WhatsNewList major={[]} others={['고친 것']} />);
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.getByText('고친 것')).toBeTruthy();
  });
});
