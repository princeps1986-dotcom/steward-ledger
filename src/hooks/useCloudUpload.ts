import { useEffect, useMemo, useState } from 'react';
import { useMemberById } from '../contexts/MemberContext';
import { useOfferingTypes } from '../contexts/OfferingTypeContext';
import { useSettings, useSettingsActions } from '../contexts/SettingsContext';
import { APP_VERSION } from '../contexts/types';
import { allowed } from '../services/auth/access';
import { reportDigest, reportKey, reportPayload, type CloudReport } from '../services/domain/cloudReport';
import { desktop } from '../services/desktopBridge';
import { useNameTag } from './useNameTag';
import { weeklyMatrixOf } from './useSummaryReport';
import type { ReportFilters } from './useReportFilters';

export type CloudMark = 'none' | 'uploaded' | 'changed';

/**
 * 종합 보고서의 [클라우드에 저장](PC앱, 관리자·재정담당, 주별·월별만).
 * 화면에서 숨긴 헌금 종류·[비활성 성도 포함] 해제와 상관없이 그 기간의 전체 표를 올립니다(같은 기간을 일부만 든 표로 덮어쓰지 않게).
 * 올린 내용의 지문을 설정에 두고, 지금 표와 다르면 "올린 뒤 바뀜"을 알립니다(입력·수정·삭제·복원 모두 잡힘).
 */
export function useCloudUpload(f: ReportFilters, active = true) {
  const types = useOfferingTypes();
  const tagOf = useNameTag();
  const memberById = useMemberById();
  const settings = useSettings();
  const { update } = useSettingsActions();
  const kind = f.personKind === 'WEEK' ? 'weekly' : f.personKind === 'MONTH' ? 'monthly' : null;
  const visible = !!desktop() && allowed('report:cloud') && !!kind;

  // active: 단추가 있는 [종합 보고서] 탭일 때만 표를 만듭니다(다른 탭에서는 계산하지 않음).
  const report = useMemo<CloudReport | null>(() => {
    const range = f.personRange;
    if (!visible || !active || !kind || !range) return null;
    // 화면 표와 입력이 같으면(숨긴 종류 없음·비활성 포함) 화면이 만든 표를 그대로 씁니다.
    const matrix = weeklyMatrixOf(f.donations, types, range, memberById);
    // 헌금이 없는 기간은 올리지 않습니다. 다만 전에 올린 기간이 0건이 되면 0건 보고서로 덮어쓸 수 있게 둡니다(안 그러면 웹에 지운 헌금이 남음).
    const uploadedBefore = !!settings.cloudUploads?.[reportKey({ kind, period: range })];
    return matrix.count > 0 || uploadedBefore ? reportPayload(kind, matrix, range, APP_VERSION, undefined, tagOf) : null;
  }, [visible, active, kind, f.personRange, f.donations, types, memberById, tagOf, settings.cloudUploads]);
  const key = report ? reportKey(report) : null;

  const [digest, setDigest] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setDigest(null);
    if (report) void reportDigest(report).then((d) => live && setDigest(d));
    return () => {
      live = false;
    };
  }, [report]);
  const saved = key ? settings.cloudUploads?.[key] : undefined;
  const mark: CloudMark = !saved || !digest ? 'none' : saved === digest ? 'uploaded' : 'changed';

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  useEffect(() => setMessage(null), [key]);

  async function upload() {
    const api = desktop();
    if (!api || !report || !key) return;
    setBusy(true);
    setMessage(null);
    const done = `${report.period.label} ${kind === 'monthly' ? '월별' : '주별'} 보고서를 클라우드에 올렸습니다.`;
    try {
      const d = await reportDigest(report);
      const r = await api.cloudUpload(key, JSON.stringify(report));
      if ('error' in r) throw new Error(r.error);
      setConfirmOpen(false);
      // 올리기는 끝났으므로, 표시 저장이 실패해도 "올리지 못함"으로 알리지 않습니다(다시 올려도 덮어쓰기라 해는 없음).
      const consentAt = settings.cloudConsentAt ?? new Date().toISOString();
      try {
        await update((cur) => ({ cloudConsentAt: cur.cloudConsentAt ?? consentAt, cloudUploads: { ...cur.cloudUploads, [key]: d } }));
        setMessage({ kind: 'info', text: done });
      } catch {
        setMessage({ kind: 'info', text: `${done} 다만 이 PC에 "올림" 표시를 저장하지 못했습니다.` });
      }
    } catch (err) {
      setConfirmOpen(false);
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }

  return {
    visible,
    /** 올릴 내역이 없거나 보고서를 불러오는 중이면 막습니다. */
    disabled: !report || f.pending || f.loadFailed || busy,
    mark,
    firstTime: !settings.cloudConsentAt,
    label: report?.period.label ?? '',
    kindLabel: kind === 'monthly' ? '월별' : '주별',
    confirmOpen,
    openConfirm: () => setConfirmOpen(true),
    closeConfirm: () => !busy && setConfirmOpen(false),
    busy,
    upload,
    message,
  };
}
