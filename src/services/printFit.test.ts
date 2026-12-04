// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { clearPrintFit, fitTablesForPrint } from './printFit';

/** 폭이 boxW인 .print-fit 상자 안에 폭이 tableW인 표(jsdom은 레이아웃이 없어 폭을 직접 정함) */
function box(boxW: number, tableW: number): HTMLTableElement {
  const div = document.createElement('div');
  div.className = 'print-fit';
  const table = document.createElement('table');
  div.appendChild(table);
  Object.defineProperty(div, 'clientWidth', { value: boxW });
  Object.defineProperty(table, 'scrollWidth', { value: tableW });
  document.body.appendChild(div);
  return table;
}

describe('인쇄 때 넓은 표를 종이 폭에 맞추기', () => {
  it('종이보다 넓은 표만 줄이고(넘치지 않게 내림), 인쇄가 끝나면 되돌린다', () => {
    document.body.innerHTML = '';
    const wide = box(1000, 1500);
    const narrow = box(1000, 800);
    fitTablesForPrint();
    expect(Number(wide.style.zoom)).toBe(0.666);
    expect(narrow.style.zoom).toBe('');
    clearPrintFit();
    expect(wide.style.zoom).toBe('');
  });
});
