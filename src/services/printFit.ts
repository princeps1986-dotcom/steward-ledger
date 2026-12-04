// 인쇄·PDF 저장 때 .print-fit 안의 표가 종이 폭(A4 가로)보다 넓으면 폭에 맞게 줄입니다(헌금 종류가 많아 열이 늘어도 오른쪽이 잘리지 않게).
// 인쇄 레이아웃의 폭은 인쇄 미디어로 바뀌는 순간(matchMedia('print')의 change)에만 잴 수 있습니다. beforeprint에서 재면 화면 폭 기준이라 틀립니다.
// zoom은 레이아웃 단계에서 적용되어 쪽 나눔·머리글 행 반복이 줄인 크기 기준으로 그대로 동작합니다(transform은 그렇지 않음).

/** .print-fit 상자마다 안의 표를 상자 폭에 맞게 줄입니다(넓지 않으면 그대로). */
export function fitTablesForPrint(root: ParentNode = document): void {
  for (const box of root.querySelectorAll<HTMLElement>('.print-fit')) {
    const table = box.querySelector<HTMLElement>('table');
    if (!table) continue;
    table.style.zoom = '';
    const k = box.clientWidth / table.scrollWidth;
    // 반올림으로 1px 넘치지 않게 내림합니다.
    if (k < 1) table.style.zoom = String(Math.floor(k * 1000) / 1000);
  }
}

export function clearPrintFit(root: ParentNode = document): void {
  for (const table of root.querySelectorAll<HTMLElement>('.print-fit table')) table.style.zoom = '';
}

/** 앱 시작 때 한 번 부릅니다. 인쇄([보고서 인쇄])와 PDF 저장([PDF 저장], printToPDF) 모두 인쇄 미디어로 바뀌므로 둘 다 적용됩니다. */
export function installPrintFit(): void {
  window.matchMedia('print').addEventListener('change', (e) => (e.matches ? fitTablesForPrint() : clearPrintFit()));
}
