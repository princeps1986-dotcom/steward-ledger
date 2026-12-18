import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { filePart } from './domain/receipt';

const { isOnOneDrive, receiptFilePath, writeNewFile, PDF_NAME } = createRequire(import.meta.url)('../../electron/receiptFiles.cjs') as {
  isOnOneDrive(dir: string, env?: Record<string, string | undefined>): boolean;
  receiptFilePath(base: string, top: string, folder: string, file: string): string;
  writeNewFile(path: string, data: Buffer): Promise<string>;
  PDF_NAME: RegExp;
};

describe('기부금영수증 성도별 PDF 저장 위치(main)', () => {
  const base = join(tmpdir(), 'docs');

  it('OneDrive 판정: 환경변수 폴더 안, OneDrive로 시작하는 경로 조각', () => {
    expect(isOnOneDrive('C:\\Users\\a\\OneDrive\\문서', {})).toBe(true);
    expect(isOnOneDrive('C:\\Users\\a\\OneDrive - 교회\\Documents', {})).toBe(true);
    expect(isOnOneDrive('D:\\Sync\\Docs', { OneDrive: 'D:\\Sync' })).toBe(true);
    expect(isOnOneDrive('C:\\Users\\a\\Documents', { OneDrive: 'C:\\Users\\a\\OneDrive' })).toBe(false);
    expect(isOnOneDrive('C:\\Users\\a\\Documents', {})).toBe(false);
  });

  it('올바른 이름 조각이면 기준 폴더 아래 경로', () => {
    expect(receiptFilePath(base, '2026_기부금_영수증', '홍길동_1234', '기부금영수증_2026_1234_홍길동.pdf')).toBe(join(base, '2026_기부금_영수증', '홍길동_1234', '기부금영수증_2026_1234_홍길동.pdf'));
    expect(receiptFilePath(base, '시연용_2026_기부금_영수증', '김영희', '시연용_기부금영수증_2026_김영희.pdf')).toContain('시연용_2026_기부금_영수증');
    // Windows 장치 이름(CON·NUL·COM1 …)은 폴더로 만들 수 없어 앞에 _를 붙임
    expect(receiptFilePath(base, '2026_기부금_영수증', 'Con', 'a.pdf')).toBe(join(base, '2026_기부금_영수증', '_Con', 'a.pdf'));
    expect(receiptFilePath(base, '2026_기부금_영수증', 'nul.x', 'a.pdf')).toBe(join(base, '2026_기부금_영수증', '_nul.x', 'a.pdf'));
    expect(receiptFilePath(base, '2026_기부금_영수증', 'Connie', 'a.pdf')).toBe(join(base, '2026_기부금_영수증', 'Connie', 'a.pdf'));
  });

  it('잘못된 조각은 거절(윗 폴더 모양, .., 구분자, 공백, 끝 마침표, 확장자)', () => {
    const ok = ['2026_기부금_영수증', '홍길동', 'a.pdf'] as const;
    expect(() => receiptFilePath(base, '2026 기부금 영수증', ok[1], ok[2])).toThrow();
    expect(() => receiptFilePath(base, '../2026_기부금_영수증', ok[1], ok[2])).toThrow();
    for (const folder of ['..', '.', 'a\\b', 'a/b', '홍 길동', '홍길동.', '']) expect(() => receiptFilePath(base, ok[0], folder, ok[2])).toThrow();
    for (const file of ['..\\a.pdf', 'a/b.pdf', 'a.txt', '.pdf']) expect(() => receiptFilePath(base, ok[0], ok[1], file)).toThrow();
  });

  it('한 장 저장 이름: 줄바꿈 같은 제어문자는 main이 거절하고, 화면은 filePart로 _로 바꿔 넘긴다', () => {
    expect(PDF_NAME.test('기부금영수증_2026_홍길\n동.pdf')).toBe(false);
    expect(PDF_NAME.test(`기부금영수증_2026_${filePart('홍길\n동')}.pdf`)).toBe(true);
  });

  it('덮어쓰지 않고 _2, _3으로 저장', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'receipt-'));
    const p = join(dir, '2026_기부금_영수증', '홍길동', 'a.pdf');
    expect(await writeNewFile(p, Buffer.from('1'))).toBe(p);
    expect(await writeNewFile(p, Buffer.from('2'))).toBe(join(dir, '2026_기부금_영수증', '홍길동', 'a_2.pdf'));
    expect(await writeNewFile(p, Buffer.from('3'))).toBe(join(dir, '2026_기부금_영수증', '홍길동', 'a_3.pdf'));
    expect(readFileSync(p, 'utf8')).toBe('1');
  });
});
