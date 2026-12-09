import { sha256Hex } from '../backup/validation';
import { withWeekday } from './dates';
import type { buildWeeklyMatrix } from './weekly';

/** 클라우드에 올리는 보고서(주별·월별 집계 표). 열람 웹사이트(report-viewer)가 같은 모양을 읽습니다. */
export type CloudReportKind = 'weekly' | 'monthly';
type Matrix = ReturnType<typeof buildWeeklyMatrix>;

export interface CloudReport {
  schema: 1;
  kind: CloudReportKind;
  period: { start: string; end: string; label: string };
  columns: { id: string; name: string }[];
  rows: { name: string; isAnonymous: boolean; cells: number[]; total: number }[];
  columnTotals: number[];
  total: number;
  count: number;
  /** 화면 요약 칸의 "인원"(표의 행 수, 무명/방문자 행 포함) */
  people: number;
  /** 기록용(웹 화면에는 보이지 않음) */
  createdAt: string;
  appVersion: string;
}

/**
 * 주별·월별 표(buildWeeklyMatrix 결과, 숨김 종류·비활성 성도를 거르지 않은 것)를 업로드 JSON으로 바꿉니다.
 * tagOf: 동명이인 구분 표기(useNameTag, 줄 key = 성도 id). 웹은 이름 글자만 보이므로 "이름(1234)"처럼 이름에 붙여 PC 앱처럼 구분합니다.
 * 연락처 뒷4자리가 클라우드로 나가는 것은 사용자 결정(2026-12-09: 웹도 PC와 똑같이 보여야 함)입니다. 직분·번호로 바꾸지 마세요.
 */
export function reportPayload(
  kind: CloudReportKind,
  matrix: Matrix,
  range: { start: string; end: string },
  appVersion: string,
  now = new Date().toISOString(),
  tagOf: (memberId: string) => string | null = () => null,
): CloudReport {
  const label = kind === 'monthly' ? range.start.slice(0, 7) : `${withWeekday(range.start)} ~ ${withWeekday(range.end)}`;
  return {
    schema: 1,
    kind,
    period: { start: range.start, end: range.end, label },
    columns: matrix.columns.map((c) => ({ id: c.id, name: c.name })),
    rows: matrix.rows.map((r) => {
      const tag = r.isAnonymous ? null : tagOf(r.key);
      return { name: tag ? `${r.name}(${tag})` : r.name, isAnonymous: r.isAnonymous, cells: [...r.cells], total: r.total };
    }),
    columnTotals: [...matrix.columnTotals],
    total: matrix.total,
    count: matrix.count,
    people: matrix.rows.length,
    createdAt: now,
    appVersion,
  };
}

/** 저장 위치 이름: weekly/2026-12-06_2026-12-12.json, monthly/2026-12.json (Worker·main이 같은 형식만 받음) */
export const reportKey = (r: { kind: CloudReportKind; period: { start: string; end: string } }): string =>
  r.kind === 'monthly' ? `monthly/${r.period.start.slice(0, 7)}.json` : `weekly/${r.period.start}_${r.period.end}.json`;

/** "올린 뒤 바뀜" 판단용 지문: 만든 시각·앱 버전을 뺀 내용의 SHA-256 */
export function reportDigest(r: CloudReport): Promise<string> {
  const { createdAt: _c, appVersion: _v, ...content } = r;
  return sha256Hex(JSON.stringify(content));
}
