import type { Member } from '../../contexts/types';
import { onlyDigits } from '../domain/amount';
import { nowIso } from '../domain/ids';
import { applyMemberSave, cleanText, compact, EMPTY_MEMBER_DRAFT } from '../domain/memberRules';
import { normalizePosition } from '../domain/positions';

export interface ImportRow {
  rowNo: number;
  /** 화면에 보이는 원본의 줄 번호(1행은 제목) */
  line: number;
  name: string;
  position: string;
  phoneLast4: string;
  isHead: boolean;
  headName: string;
}

type ImportStatus = 'OK' | 'WARN' | 'ERROR' | 'DUPLICATE';

export interface PreviewRow extends ImportRow {
  status: ImportStatus;
  messages: string[];
  duplicateOfId?: string;
  /** 대표자 연결 대상: 파일 내 행 번호 또는 기존 성도 id */
  headRef?: { kind: 'FILE'; rowNo: number } | { kind: 'EXISTING'; memberId: string };
}

export interface ImportStats {
  created: number;
  skipped: number;
  overwritten: number;
  errors: number;
}

const HEADER_ALIASES: Record<keyof Omit<ImportRow, 'rowNo' | 'line'>, string[]> = {
  name: ['이름', '성명'],
  position: ['직분'],
  phoneLast4: ['연락처뒷4자리', '연락처 뒷4자리', '연락처뒷자리', '전화뒷자리'],
  isHead: ['대표자여부', '대표자 여부', '세대주여부', '세대주 여부'], // 세대주…: 예전 양식 호환
  headName: ['대표자이름', '대표자 이름', '대표자', '세대주이름', '세대주 이름', '세대주'],
};

const TEMPLATE_HEADERS = ['이름', '직분', '연락처뒷4자리', '대표자여부', '대표자이름'];

export function templateCsv(): string {
  const rows = [TEMPLATE_HEADERS, ['김철수', '집사', '1234', 'Y', ''], ['이영희', '권사', '5678', 'N', '김철수']];
  return '﻿' + rows.map((r) => r.join(',')).join('\r\n');
}

/** UTF-8(BOM 유무 무관) 또는 CP949(EUC-KR) 자동 감지 */
export function decodeCsvBytes(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('euc-kr').decode(bytes);
  }
}

/** 읽은 행에 원본 줄 번호(1행은 제목)를 실어 나르는 이름 */
export const LINE_KEY = '__line';


/** 붙여넣은 글(탭 구분)을 줄 단위 칸으로 나눕니다. 빈 줄은 빼고, 줄 번호는 제목 줄을 1행으로 셉니다(중간의 빈 줄도 번호는 차지). */
export function splitPastedTable(text: string): { line: number; cells: string[] }[] {
  // 첫 칸이 빈 제목 줄은 탭으로 시작하므로, 나누기 전에 trim하지 않습니다.
  const lines = text.split(/\r?\n/);
  const first = lines.findIndex((l) => l.trim());
  return lines.flatMap((l, i) => (l.trim() ? [{ line: i - first + 1, cells: l.split('\t').map((c) => c.trim()) }] : []));
}

/** 파일에서 헤더 기준 행 목록을 읽습니다. 값은 모두 문자열이며 수식은 평가하지 않습니다. */
export async function readImportFile(file: File): Promise<Record<string, string>[]> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.csv')) {
    const Papa = (await import('papaparse')).default;
    // 제목 앞의 빈 줄만 먼저 떼고(뗀 줄 수는 줄 번호에 더함), 중간의 빈 줄은 줄 번호를 매긴 뒤에 버립니다.
    const raw = decodeCsvBytes(bytes);
    const lead = raw.match(/^([\s,]*\n)+/)?.[0] ?? '';
    const skipped = (lead.match(/\n/g) ?? []).length;
    const text = raw.slice(lead.length);
    // 구분 문자(쉼표·탭·세미콜론)는 빈 줄을 빼고 알아냅니다. 빈 줄이 섞이면 자동 판별이 쉼표로 떨어집니다.
    const { delimiter } = Papa.parse(text, { preview: 10, skipEmptyLines: 'greedy' }).meta;
    const parsed = Papa.parse<Record<string, string>>(text, {
      delimiter,
      header: true,
      transformHeader: (h) => h.trim(),
    });
    // 따옴표 안의 줄바꿈(엑셀 칸 안 Alt+Enter)은 한 기록이 여러 줄을 차지하므로, 그만큼 다음 번호를 늘립니다.
    let line = 2 + skipped;
    return parsed.data.flatMap((rec) => {
      const joined = Object.values(rec).join('');
      const at = line;
      line += 1 + (joined.match(/\n/g)?.length ?? 0);
      return joined.trim() ? [{ ...rec, [LINE_KEY]: String(at) }] : [];
    });
  }
  throw new Error('CSV(.csv) 파일만 가져올 수 있습니다.');
}

/** 붙여넣은 표에서 이름 열로 인정하는 제목 */
const PASTE_NAME_HEADERS = ['이름', '성명', '성도명', '성도'];

/** 표 계산 프로그램에서 복사한 표(탭 구분, 첫 줄은 제목)에서 이름 열만 읽어 파일과 같은 행 목록으로 바꿉니다. */
export function parsePastedTable(text: string): Record<string, string>[] {
  const table = splitPastedTable(text);
  const col = table[0]?.cells.findIndex((h) => PASTE_NAME_HEADERS.includes(h)) ?? -1;
  if (col < 0) throw new Error(`첫 줄은 제목 줄이어야 하며 ${PASTE_NAME_HEADERS.join('·')} 중 하나가 있어야 합니다. 제목 줄까지 선택해 복사한 뒤 붙여넣으세요.`);
  return table.slice(1).flatMap(({ line, cells }) => (cells[col] ? [{ 이름: cells[col], [LINE_KEY]: String(line) }] : []));
}

/** 여러 제목 이름 중 처음 있는 칸의 값을 읽습니다. 명단·헌금 불러오기가 함께 씁니다. */
export const pick = (rec: Record<string, string>, aliases: string[]): string => {
  for (const a of aliases) if (rec[a] !== undefined) return cleanText(String(rec[a])).trim();
  return '';
};

/** 줄에 문제를 적는 도우미. 오류가 경고보다 앞서며, 오류가 된 줄은 경고로 내려가지 않습니다. 명단·헌금 불러오기가 함께 씁니다. */
export function rowNotes(row: { status: string; messages: string[] }) {
  return {
    fail: (msg: string) => {
      row.messages.push(msg);
      row.status = 'ERROR';
    },
    warn: (msg: string) => {
      row.messages.push(msg);
      if (row.status === 'OK') row.status = 'WARN';
    },
  };
}

/**
 * 파일의 연락처 칸 → 뒷 4자리(성도·헌금 가져오기 공통). 엑셀이 앞자리 0을 지운 값(123)은 0123으로 되돌리고,
 * 전화번호 하나로 보이는 값(숫자·-·공백·괄호·점만, 7~11자리)은 마지막 4자리를 씁니다.
 * 그 밖의 값(5~6자리 오타, 번호 둘, 내선, 1.01E+10 같은 엑셀 지수 표기)은 짐작하지 않고 숫자 그대로 돌려줘 오류로 보이게 합니다.
 */
export function importedLast4(raw: string): string {
  const s = raw.normalize('NFKC').trim();
  const d = onlyDigits(s);
  if (d.length <= 4) return d && d.padStart(4, '0');
  return /^[\d\s\-().]+$/.test(s) && d.length >= 7 && d.length <= 11 ? d.slice(-4) : d;
}

/** importedLast4가 4자리를 만들지 못한 값의 안내 */
export const unreadablePhone = (raw: string): string => `연락처 '${raw.trim()}'를 읽을 수 없습니다. 전화번호 하나나 뒷 4자리만 적어 주세요.`;

export function normalizeRows(raw: Record<string, string>[]): ImportRow[] {
  return raw.map((rec, i) => ({
    rowNo: i + 2, // 1행은 헤더
    line: Number(rec[LINE_KEY]) || i + 2,
    name: pick(rec, HEADER_ALIASES.name),
    position: pick(rec, HEADER_ALIASES.position),
    phoneLast4: pick(rec, HEADER_ALIASES.phoneLast4).trim(), // 원래 값을 두고 buildPreview가 뒷 4자리로 읽음(번호 둘·내선을 가려내려고)
    isHead: /^(y|yes|예|o|1|true|대표자|세대주)$/i.test(pick(rec, HEADER_ALIASES.isHead)),
    headName: pick(rec, HEADER_ALIASES.headName),
  }));
}

function isSamePerson(m: { name: string; phoneLast4?: string }, r: ImportRow): boolean {
  if (compact(m.name) !== compact(r.name)) return false;
  if (r.phoneLast4 && m.phoneLast4) return m.phoneLast4 === r.phoneLast4;
  return true; // 비교할 식별 정보가 없으면 이름 일치만으로 중복 처리(안전 측)
}

export function buildPreview(rows: ImportRow[], existing: Member[]): PreviewRow[] {
  const preview: PreviewRow[] = rows.map((r) => {
    const row: PreviewRow = { ...r, status: 'OK', messages: [] };
    const { fail, warn } = rowNotes(row);
    if (!r.name) fail('이름이 없습니다.');
    const digits = onlyDigits(r.phoneLast4);
    row.phoneLast4 = digits ? importedLast4(r.phoneLast4) : ''; // 숫자가 없으면('없음', '-') 연락처 없음
    if (digits && row.phoneLast4.length !== 4) fail(unreadablePhone(r.phoneLast4));
    else if (digits.length > 4) warn(`전화번호에서 뒷4자리만 씁니다: ${row.phoneLast4}`);
    else if (digits && digits.length < 4) warn(`연락처 앞자리 0 보정: ${row.phoneLast4}`);
    if (r.isHead && r.headName) warn('대표자로 지정되어 대표자이름은 무시됩니다.');
    return row;
  });

  // 이름별로 묶어 두고 같은 이름끼리만 비교합니다(행마다 전체를 훑지 않도록). 이름은 띄어쓰기를 뺀 값으로 묶습니다.
  const groupBy = <T,>(list: readonly T[], keep: (x: T) => boolean, name: (x: T) => string): Map<string, T[]> => {
    const out = new Map<string, T[]>();
    for (const x of list) {
      if (!keep(x)) continue;
      const k = compact(name(x));
      if (!out.has(k)) out.set(k, []);
      out.get(k)!.push(x);
    }
    return out;
  };

  // 파일 내 중복
  const seen = new Map<string, PreviewRow[]>();
  for (const row of preview) {
    if (row.status === 'ERROR') continue;
    const same = seen.get(compact(row.name)) ?? [];
    if (same.some((s) => isSamePerson(s, row))) {
      row.status = 'ERROR';
      row.messages.push('파일 안에 같은 사람이 이미 있습니다.');
      continue;
    }
    seen.set(compact(row.name), [...same, row]);
  }

  // 대표자 연결 확인
  const fileHeadsByName = groupBy(preview, (p) => p.isHead && p.status !== 'ERROR', (p) => p.name);
  const existingHeadsByName = groupBy(existing, (m) => m.isActive && m.isFamilyHead, (m) => m.name);
  const existingByName = groupBy(existing, () => true, (m) => m.name);
  for (const row of preview) {
    if (row.status === 'ERROR' || row.isHead || !row.headName) continue;
    const headKey = compact(row.headName);
    const existingHeads = existingHeadsByName.get(headKey) ?? [];
    // 이미 등록된 대표자와 같은 사람인 파일 행(같은 명단을 다시 가져올 때)은 등록된 쪽 하나로 셉니다.
    const fileHeads = (fileHeadsByName.get(headKey) ?? []).filter((f) => !existingHeads.some((e) => isSamePerson(e, f)));
    // 파일의 대표자가 이미 등록된 성도인데 대표자가 아니면, 불러오기는 그 성도를 대표자로 바꾸지 않으므로(덮어쓰기는 직분·연락처만)
    // 그대로 연결하면 그 성도가 속한 다른 묶음에 들어가거나 대표자 없는 묶음이 생깁니다. 연결하지 않고 알립니다.
    const registered = fileHeads.length === 1 && existingHeads.length === 0 ? existingByName.get(headKey)?.find((m) => isSamePerson(m, fileHeads[0])) : undefined;
    if (registered) {
      row.status = 'ERROR';
      row.messages.push(
        registered.isFamilyHead
          ? `대표자 '${row.headName}'은(는) 비활성 성도입니다. 성도 화면에서 다시 활성으로 바꾼 뒤 다시 가져오세요.`
          : `대표자 '${row.headName}'은(는) 이미 등록된 성도지만 대표자가 아닙니다. 성도 화면에서 대표자로 바꾼 뒤 다시 가져오세요.`,
      );
    } else if (fileHeads.length === 1 && existingHeads.length === 0) row.headRef = { kind: 'FILE', rowNo: fileHeads[0].rowNo };
    else if (fileHeads.length === 0 && existingHeads.length === 1) row.headRef = { kind: 'EXISTING', memberId: existingHeads[0].id };
    else if (fileHeads.length + existingHeads.length === 0) {
      row.status = 'ERROR';
      row.messages.push(`대표자 '${row.headName}'을(를) 찾을 수 없습니다.`);
    } else {
      row.status = 'ERROR';
      row.messages.push(`대표자 '${row.headName}'이(가) 여러 명이라 특정할 수 없습니다.`);
    }
  }

  // 기존 성도와 중복
  const rowByMember = new Map<string, PreviewRow>();
  for (const row of preview) {
    if (row.status === 'ERROR') continue;
    // 연락처가 없는 동명이인도 같은 사람 후보가 되므로, 연락처까지 같은 성도를 먼저 고릅니다(덮어쓰기가 엉뚱한 성도를 고치지 않게).
    const cands = existingByName.get(compact(row.name))?.filter((m) => isSamePerson(m, row)) ?? [];
    const dup = cands.find((m) => row.phoneLast4 && m.phoneLast4 === row.phoneLast4) ?? cands[0];
    const first = dup && rowByMember.get(dup.id);
    if (first) {
      // 둘 다 덮어쓰면 뒤 행이 앞 행을 지워 한 사람이 빠지므로 막습니다.
      row.status = 'ERROR';
      row.messages.push(`${first.line}행과 같은 기존 성도를 가리켜 구분할 수 없습니다. 동명이인이면 성도 화면에서 기존 성도의 연락처를 먼저 넣고 다시 가져오세요. 이 행이 기존 성도이면 ${first.line}행을 [제외]하세요.`);
    } else if (dup) {
      rowByMember.set(dup.id, row);
      row.duplicateOfId = dup.id;
      row.status = 'DUPLICATE';
      // 기존 성도에 연락처가 없으면 행에 연락처를 넣어도 구별되지 않습니다(isSamePerson).
      const hint = dup.phoneLast4
        ? '동명이인이면 [수정]에서 연락처 뒷4자리를 넣으세요.'
        : '기존 성도에 연락처가 없어 구분할 수 없습니다. 동명이인이면 성도 화면에서 기존 성도의 연락처를 먼저 넣으세요.';
      row.messages.push(`이미 등록된 ${dup.isActive ? '' : '비활성 '}성도와 같습니다. ${hint}`);
    }
  }
  return preview;
}

/** 미리보기 결과를 명단에 반영합니다. 대표자 행을 먼저 생성한 뒤 구성원을 연결합니다. */
export function applyImport(
  preview: PreviewRow[],
  overwriteRowNos: Set<number>,
  existing: Member[],
): { members: Member[]; stats: ImportStats } {
  let members = [...existing];
  // applyMemberSave는 끝에 덧붙이기만 하므로 기존 성도의 자리는 그대로입니다.
  const indexById = new Map(existing.map((m, i) => [m.id, i]));
  const stats: ImportStats = { created: 0, skipped: 0, overwritten: 0, errors: 0 };
  const createdIdByRow = new Map<number, string>();
  const now = nowIso();

  const createRow = (row: PreviewRow, headMemberId: string) => {
    const res = applyMemberSave(members, {
      ...EMPTY_MEMBER_DRAFT,
      name: row.name,
      position: normalizePosition(row.position),
      phoneLast4: row.phoneLast4,
      isFamilyHead: row.isHead,
      headMemberId,
    });
    if (!res.ok) {
      stats.errors++;
      return;
    }
    members = res.members;
    createdIdByRow.set(row.rowNo, res.saved.id);
    stats.created++;
  };

  const ordered = [...preview].sort((a, b) => Number(b.isHead) - Number(a.isHead));
  for (const row of ordered) {
    if (row.status === 'ERROR') {
      stats.errors++;
      continue;
    }
    if (row.status === 'DUPLICATE') {
      if (!overwriteRowNos.has(row.rowNo) || !row.duplicateOfId) {
        stats.skipped++;
        continue;
      }
      const i = indexById.get(row.duplicateOfId);
      if (i !== undefined) {
        const m = (members[i] = { ...members[i] }); // 덮어쓸 성도만 복사해서 바꿉니다.
        // 덮어쓰기는 직분·연락처만 갱신합니다(묶음 연결은 유지).
        if (normalizePosition(row.position)) m.position = normalizePosition(row.position);
        if (row.phoneLast4) m.phoneLast4 = row.phoneLast4;
        m.updatedAt = now;
        stats.overwritten++;
      }
      continue;
    }
    let headMemberId = '';
    if (row.headRef?.kind === 'EXISTING') headMemberId = row.headRef.memberId;
    // 파일 대표자가 이미 등록된 성도면 위 판정에서 오류가 되므로, FILE 연결은 항상 이번에 만든 행을 가리킵니다.
    if (row.headRef?.kind === 'FILE') headMemberId = createdIdByRow.get(row.headRef.rowNo) ?? '';
    createRow(row, headMemberId);
  }
  return { members, stats };
}
