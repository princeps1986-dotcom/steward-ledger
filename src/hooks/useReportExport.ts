import { useCallback, useEffect, useState } from 'react';
import { desktop, type SavedFileInfo } from '../services/desktopBridge';
import { useExclusive } from './exclusive';
import { type ReportFilters } from './useReportFilters';

/** 인쇄·PDF 저장 */
export function useReportExport(f: ReportFilters) {
  const [busy, setBusy] = useState(false);
  const [message, setMessageState] = useState<string | null>(null);
  const [saved, setSaved] = useState<SavedFileInfo | null>(null);

  // 안내 문구를 바꿀 때 이전 저장 파일 버튼은 함께 지웁니다(다른 문구 옆에 남지 않도록).
  const say = useCallback((text: string | null) => {
    setMessageState(text);
    setSaved(null);
  }, []);

  // 데스크톱 앱: PDF 저장이 끝나면 저장 위치를 받아 폴더를 열고 [파일 열기] 버튼을 보여 줍니다.
  useEffect(
    () =>
      desktop()?.onDownloadDone((info) => {
        setMessageState(`${info.name} 저장 완료 — 저장 폴더를 엽니다.`);
        setSaved(info);
        void desktop()?.showInFolder(info.path); // 저장이 끝나면 폴더를 자동으로 엽니다.
      }),
    [],
  );

  // 두 번 눌러도 파일·폴더 창이 하나만 열리게 합니다.
  const openOnce = useExclusive();
  const showOnce = useExclusive();
  const openSaved = useCallback(() => openOnce(async () => {
    if (!saved) return;
    const err = await desktop()?.openFile(saved.path);
    if (err) {
      setMessageState(`파일을 열지 못했습니다: ${err}`);
      setSaved(null);
    }
  }), [openOnce, saved]);
  const showSaved = useCallback(() => showOnce(async () => {
    if (saved) await desktop()?.showInFolder(saved.path);
  }), [showOnce, saved]);

  // 종합 보고서는 합산 기준과 무관하므로 파일명에 넣지 않습니다(기준은 개인별·대표자별 탭 대표자 합산에서만 씁니다).
  const fileName = f.isDay
    ? `일별헌금보고서_${f.week.start}.pdf`
    : f.isWeek
    ? `주별헌금보고서_${f.week.start}_${f.week.end}.pdf`
    : f.personKind === 'MONTH'
      ? `월별헌금보고서_${f.year}-${String(f.periodValue).padStart(2, '0')}.pdf`
      : `헌금결산_${f.label}.pdf`;

  // 데스크톱 앱은 PDF 파일로 바로 저장하고, 웹 브라우저는 인쇄 창을 열어 '대상: PDF로 저장'을 선택하게 합니다.
  const savePdf = useCallback(async () => {
    const d = desktop();
    if (!d) {
      say("인쇄 창에서 대상을 'PDF로 저장'으로 선택하세요.");
      window.print();
      return;
    }
    setBusy(true);
    // 인쇄 중에만 전체 행을 그리는 화면이 있어, 인쇄와 같은 상태가 되도록 이벤트를 직접 보냅니다.
    window.dispatchEvent(new Event('beforeprint'));
    try {
      // 저장이 끝나면 main이 응답보다 먼저 download:done을 보내 완료 문구·[파일 열기]를 띄우므로 여기서 문구를 바꾸지 않습니다.
      await d.savePdf(fileName);
    } catch (err) {
      say(`PDF 저장 실패: ${(err as Error).message}`);
    } finally {
      window.dispatchEvent(new Event('afterprint'));
      setBusy(false);
    }
  }, [fileName, say]);

  const fileActions = saved
    ? [
        { label: '파일 열기', onClick: () => void openSaved() },
        { label: '폴더 열기', onClick: () => void showSaved() },
      ]
    : undefined;

  return { busy, message, fileActions, savePdf, print: () => window.print() };
}
