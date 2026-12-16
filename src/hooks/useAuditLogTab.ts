import { useEffect, useMemo, useState } from 'react';
import { useAllAudits, useDonationActions, useDonationYears } from '../contexts/DonationContext';
import { useNameTag } from './useNameTag';
import { useOfferingTypeById } from '../contexts/OfferingTypeContext';
import type { AuditLog, Donation } from '../contexts/types';
import { formatWon } from '../services/domain/amount';
import { auditLogsForPeriod } from '../services/domain/auditFilter';
import { AUDIT_KEY_RE, listAuditKeys } from '../services/storage/storageService';
import { formatDateTime } from '../services/domain/dates';
import { type ReportFilters } from './useReportFilters';

/** 이력 한 줄에 보여 줄 헌금 내역(성도명 구분 표기를 작게 붙이기 위해 부분별로 나눔). null = 삭제됨 */
export interface AuditDonationView {
  date: string;
  name: string;
  tag: string | null;
  typeName: string;
  amount: string;
  memo: string | null;
}

/**
 * 수정·삭제 이력 탭: 지금 보고 있는 보고서(연/분기/월/주)의 기간에 해당하는 내역의 이력만 보여 줍니다.
 * 기간 삭제는 지운 범위·건수·금액·종류별 합계를 요약(summary) 한 줄로 보여 줍니다.
 * 이력의 변경 전·후 내역 중 하나라도 보고서 기간에 속하면 포함합니다(날짜를 다른 기간으로 옮긴 수정도 양쪽 보고서에서 보임).
 * 연도를 옮긴 수정은 새 연도의 이력 장부에 기록되므로 모든 연도의 이력을 불러와 날짜로 거릅니다.
 */
export function useAuditLogTab(f: ReportFilters) {
  const { ensureAuditYear, releaseAudits } = useDonationActions();
  // 모든 연도의 이력을 올리므로, 이 탭을 떠나면 메모리에서 내립니다.
  useEffect(() => releaseAudits, [releaseAudits]);
  const years = useDonationYears();
  const audits = useAllAudits();
  const typeById = useOfferingTypeById();
  const tagOf = useNameTag(true);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setFailed(false);
    // 헌금을 모두 지운 해도 이력은 남으므로, 이력이 저장된 연도를 모두 불러옵니다(헌금 연도 목록이 바뀌면 다시 확인).
    listAuditKeys()
      .then((keys) => Promise.all(keys.map((k) => ensureAuditYear(AUDIT_KEY_RE.exec(k)![1]))))
      .catch(() => live && setFailed(true)); // 0건으로 보이지 않게 화면에 알립니다.
    return () => {
      live = false;
    };
  }, [ensureAuditYear, years]);

  const { isRange, week, year, months } = f;
  const logs = useMemo(() => {
    const describe = (d: Donation | null): AuditDonationView | null =>
      d
        ? {
            date: d.date,
            name: d.donorDisplayName,
            tag: tagOf(d.memberId),
            typeName: typeById.get(d.offeringTypeId)?.name ?? '(삭제된 종류)',
            amount: formatWon(d.amount),
            memo: d.memo ?? null,
          }
        : null;
    const count = (n: number) => `${n.toLocaleString('ko-KR')}건`;
    const typeOf = (id: string) => typeById.get(id);
    return auditLogsForPeriod(Object.values(audits).flat(), { isWeek: isRange, week, year, months }).map((l: AuditLog) => {
      const common = { id: l.id, time: formatDateTime(l.timestamp), reason: l.reason, actor: l.actor ?? '' };
      if (l.action !== 'PERIOD_DELETE')
        return { ...common, actionLabel: l.action === 'UPDATE' ? '수정' : '삭제', before: describe(l.beforeSnapshot), after: describe(l.afterSnapshot), summary: null };
      const parts = [...l.byType]
        .sort((a, b) => (typeOf(a.offeringTypeId)?.sortOrder ?? Number.MAX_SAFE_INTEGER) - (typeOf(b.offeringTypeId)?.sortOrder ?? Number.MAX_SAFE_INTEGER))
        .map((t) => `${typeOf(t.offeringTypeId)?.name ?? '(삭제된 종류)'} ${count(t.count)} ${formatWon(t.amount)}`);
      const summary = `${l.from} ~ ${l.to} · ${count(l.count)} · ${formatWon(l.amount)}${parts.length ? ` (${parts.join(', ')})` : ''}`;
      return { ...common, actionLabel: '기간 삭제', before: null, after: null, summary };
    });
  }, [audits, typeById, tagOf, isRange, week, year, months]);
  return { logs, failed };
}
