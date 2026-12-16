import { useEffect, useMemo, useRef, useState } from 'react';
import { useMonthReader } from '../contexts/DonationContext';
import { useMemberById, useMembers } from '../contexts/MemberContext';
import { useOfferingTypeById } from '../contexts/OfferingTypeContext';
import type { Donation } from '../contexts/types';
import { formatWon } from '../services/domain/amount';
import { readMemberDonations } from '../services/storage/storageService';
import { familyKeyOf, familyKeyOfMember } from '../services/domain/family';
import { currentHeadOf } from '../services/domain/memberRules';
import { receiptByType } from '../services/domain/receipt';
import { memberLabel } from '../services/domain/search';
import { compareFixed, compareKo } from '../services/domain/compare';
import type { PickerOption } from '../components/shared/MemberPicker';
import { useDebouncedValue, useMonthVersionKey, type ReportFilters } from './useReportFilters';

/** 개인별·대표자별 조회 */
export function usePersonalReport(f: ReportFilters) {
  const members = useMembers();
  const memberById = useMemberById();
  const typeById = useOfferingTypeById();
  const readMonth = useMonthReader();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pickedMode, setPickedMode] = useState<'PERSON' | 'FAMILY'>('PERSON');
  // 대표자 합산으로 들어갈 때마다 집계 기준은 현재 묶음으로 시작합니다(납부 당시 기준이 남아 있지 않도록).
  const setMode = (m: 'PERSON' | 'FAMILY') => {
    setPickedMode(m);
    if (m === 'FAMILY') f.setBasis('CURRENT');
  };
  // 대표자 합산은 연도별 보고서에서만 가능합니다. 다른 기간에서는 선택과 무관하게 개인 기준입니다.
  const mode = f.periodType === 'YEAR' ? pickedMode : 'PERSON';
  const selected = selectedId ? memberById.get(selectedId) ?? null : null;

  // 비활성 성도도 과거 내역 조회를 위해 선택 대상에 포함(검색은 선택 칸이 함)
  const options = useMemo(() => [...members].sort((a, b) => compareKo(a.name, b.name)).map((m): PickerOption => ({ id: m.id, label: memberLabel(m), member: m })), [members]);

  // 보고서 기간의 내역을 메모리에 올리지 않고 직접 읽습니다. 개인·현재 묶음은 memberId 색인으로 그 성도들의 내역만 읽어 기간 안의 행만 복호화하고,
  // 납부 당시 묶음은 색인이 없어 기간의 달을 하나씩 읽으며 거릅니다(메모리에는 한 달치만. 이미 메모리에 올라온 달은 다시 읽지 않음).
  const { listMonths, listRange, basis } = f;
  const versionKey = useMonthVersionKey(listMonths);
  const memberIds = useMemo(() => {
    if (!selected) return null;
    if (mode === 'PERSON') return [selected.id];
    if (basis === 'SNAPSHOT') return null;
    const key = familyKeyOfMember(selected);
    return members.filter((m) => familyKeyOfMember(m) === key).map((m) => m.id);
  }, [selected, mode, basis, members]);
  // 선택·기간·대상 성도가 같으면 같은 조회입니다(이 값과 versionKey가 바뀔 때만 다시 읽음).
  const queryKey = selected ? [selected.id, mode, basis, listMonths.join(','), listRange?.start ?? '', listRange?.end ?? '', memberIds?.join(',') ?? ''].join('|') : '';
  const [found, setFound] = useState<{ key: string; memberId: string; list: Donation[] } | null>(null);
  const [failedKey, setFailedKey] = useState('');
  const latest = useRef({ selected, memberIds, listMonths, listRange, memberById });
  latest.current = { selected, memberIds, listMonths, listRange, memberById };
  useEffect(() => {
    const { selected: who, memberIds: ids, listMonths: yms, listRange: range, memberById: byId } = latest.current;
    if (!who) return;
    let stop = false;
    const months = new Set(yms);
    const inPeriod = (d: Pick<Donation, 'date'>) => months.has(d.date.slice(0, 7)) && (!range || (d.date >= range.start && d.date <= range.end));
    const load = async (): Promise<Donation[]> => {
      if (ids) return readMemberDonations(ids, inPeriod); // 날짜로 먼저 거르고 기간 안의 행만 복호화
      const key = familyKeyOfMember(who);
      const out: Donation[] = [];
      for (const ym of yms) {
        if (stop) break;
        for (const d of await readMonth(ym)) if (inPeriod(d) && familyKeyOf(d, 'SNAPSHOT', byId) === key) out.push(d);
      }
      return out;
    };
    void load()
      .then((list) => {
        if (stop) return;
        setFound({ key: queryKey, memberId: who.id, list: list.sort((a, b) => compareFixed(b.date, a.date) || compareFixed(b.createdAt, a.createdAt)) }); // 최신순([전체 입력 내역]과 같음)
        setFailedKey('');
      })
      .catch(() => {
        if (!stop) setFailedKey(`${queryKey}#${versionKey}`); // 읽기 실패: '불러오는 중'을 끝내고 알립니다(선택·데이터가 바뀌면 다시 시도).
      });
    return () => {
      stop = true;
    };
  }, [queryKey, versionKey, readMonth]);
  // 앞서 읽은 내역이 있어도 다시 읽기에 실패했으면 실패입니다(고치기 전 금액으로 영수증이 나가지 않게).
  const failed = !!selected && failedKey === `${queryKey}#${versionKey}`;
  const loading = !!selected && found?.key !== queryKey && !failed;
  // 새 결과를 기다리는 동안에도 같은 성도의 마지막 결과를 남깁니다(기준 전환 때 표가 비었다 채워지며 깜박이지 않게).
  // 성도가 바뀌거나 읽기가 실패하면 버립니다.
  const rows = useMemo(() => (found && selected && found.memberId === selected.id && !failed ? found.list : []), [found, selected, failed]);
  const stale = loading && rows.length > 0;
  // 0.3초 안에 끝나는 조회는 '불러오는 중' 문구를 띄우지 않습니다(깜빡임 방지).
  const slow = useDebouncedValue(loading, 300);

  const head = selected?.familyGroupId ? currentHeadOf(members, selected.familyGroupId) : undefined;
  const byType = useMemo(() => receiptByType(rows, typeById), [rows, typeById]);

  return {
    options,
    selectedId,
    select: (id: string) => {
      setSelectedId(id || null);
      // 선택을 풀면 조회 방식·합산 기준도 처음 상태(개인 기준·현재 묶음)로 복구합니다.
      if (!id) {
        setPickedMode('PERSON');
        f.setBasis('CURRENT');
      }
    },
    selectedLabel: selected ? memberLabel(selected) : '',
    /** 대표자 합산 조회에서 보여 줄 현재 대표자(묶음에 연결되지 않은 성도는 본인이 대표자) */
    headLabel: !selected ? '' : !selected.familyGroupId ? memberLabel(selected) : head ? memberLabel(head) : '(대표자 없음)',
    hasSelection: !!selected,
    /** 기부금영수증의 기부자 성명: 개인 기준은 본인, 대표자 합산은 현재 대표자(묶음 없으면 본인, 대표자 없으면 '') */
    donorName: !selected ? '' : mode === 'FAMILY' && selected.familyGroupId ? head?.name ?? '' : selected.name,
    loading,
    stale,
    slow,
    failed,
    mode,
    setMode,
    rows: rows.map((d) => ({
      donation: d,
      typeName: typeById.get(d.offeringTypeId)?.name ?? '(삭제된 종류)',
      amountLabel: formatWon(d.amount),
    })),
    byType,
    total: rows.reduce((s, d) => s + d.amount, 0),
  };
}
