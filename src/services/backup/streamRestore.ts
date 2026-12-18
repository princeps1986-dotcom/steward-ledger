import type { AppSettings, AuditLog, BackupEnvelope, Donation, Member, OfferingType } from '../../contexts/types';
import { assertNoDemo } from '../demo/demoState';
import { setRestoreProgress, withRestoring } from './backupBusy';
import { stripBirthDate } from '../domain/memberRules';
import { AUDIT_KEY_RE, auditKey, KEYS } from '../storage/keys';
import { getItem, listAuditKeys, listDonationMonths, monthWrite, strayRowWrites, transact, wipeDonationsWrites, type Write } from '../storage/storageService';
import { planMerge, remapAudits, remapDonations, restoredLists, type MergePlan, type RestoreOverwrite } from './mergeRules';
import { Sha256 } from './sha256';
import type { DesktopApi } from '../desktopBridge';
import { fillReason, isAuditLike, isDonation, isMember, isOfferingType, NDJSON_PREFIX, NDJSON_VERSION } from './validation';
import { assertAllowed } from '../auth/access';

/**
 * 큰 백업을 파일째 메모리에 올리지 않고 줄 단위로 읽어 복원합니다(줄 단위 형식 .json/.json.gz 전용; 오래된 한 덩어리 JSON은 기존 방식).
 * 1단계(scanBackupFile): 파일 전체를 한 번 읽으며 SHA-256과 각 줄의 형식을 검증하고 연도별 건수를 셉니다. 아무것도 쓰지 않습니다.
 * 2단계(restoreFromFile): 검증된 파일을 다시 읽으며 달마다 따로 저장합니다(한 달치만 메모리에 둠).
 * 달마다 따로 저장하므로 전체가 하나의 트랜잭션은 아니며, 시작할 때 '복원 중' 표시를 남기고 끝나면 지웁니다. 중간에 꺼지면 표시가 남아
 * 다음 실행 때 알려 줍니다(같은 백업으로 다시 복원하면 됨).
 */

/** 줄 단위로 읽을 수 있는 백업 파일(브라우저 File·Blob) */
export interface ReadableBackup {
  name?: string;
  stream(): ReadableStream<Uint8Array>;
}

const MONTH_RE = /^\d{4}-\d{2}$/;
/**
 * 한 줄의 최대 길이(글자 수). 정상 백업의 가장 긴 줄(한 달치 헌금·한 해 이력)보다 훨씬 크게 잡되,
 * 줄바꿈이 없는 거대한 줄이나 압축 폭탄으로 메모리가 끝없이 늘어 앱이 멈추지 않게 합니다(main의 backupVerify.cjs도 같은 값).
 */
export const MAX_LINE_CHARS = 64 * 1024 * 1024;
const TOO_LONG = '백업 파일의 한 줄이 너무 깁니다. 손상되었거나 이 앱의 백업 파일이 아닙니다.';

/**
 * 암호화한 백업(.slbk)을 줄 단위로 읽을 수 있는 파일처럼 감쌉니다: 화면은 키를 모르므로 main이 풀어서(압축도 풀어서) 조각으로 건넵니다.
 * 검사·복원이 파일을 여러 번 읽으므로 stream()을 부를 때마다 새로 엽니다. 이름이 .json이라 readFileLines는 압축을 다시 풀지 않습니다.
 */
export function decryptedBackup(api: Pick<DesktopApi, 'openBackupReader' | 'readBackup' | 'closeBackupReader'>, file: File | string, password?: string): ReadableBackup {
  return {
    name: 'backup.json',
    stream() {
      let id: Promise<number> | null = null;
      return new ReadableStream<Uint8Array>({
        async pull(c) {
          id ??= api.openBackupReader(file, password);
          const chunk = await api.readBackup(await id);
          if (chunk) c.enqueue(chunk);
          else c.close(); // 끝까지 읽으면 main이 스스로 닫습니다.
        },
        async cancel() {
          if (id) await api.closeBackupReader(await id).catch(() => undefined);
        },
      });
    },
  };
}

/**
 * 예전 한 덩어리 JSON 백업(검증을 마친 내용)을 줄 단위 백업처럼 읽게 감쌉니다. 복원 규칙을 줄 단위 복원(restoreFromFile) 한 곳에만 두기 위함입니다.
 * 체크섬은 이미 확인했으므로 끝 줄에 값을 넣지 않습니다(scanBackupFile에 hashChecked: true로 넘김). 예전 파일은 작아 메모리에 한 번에 만듭니다.
 */
export function payloadBackup(env: Pick<BackupEnvelope, 'appVersion' | 'exportedAt' | 'payload'>): ReadableBackup {
  const line = (o: unknown): string => `${JSON.stringify(o)}\n`;
  const { payload: p } = env;
  const byMonth = new Map<string, Donation[]>();
  for (const list of Object.values(p.donationsByYear)) {
    for (const d of list) {
      const ym = d.date.slice(0, 7);
      if (!byMonth.has(ym)) byMonth.set(ym, []);
      byMonth.get(ym)!.push(d);
    }
  }
  const blob = new Blob([
    line({ ndjson: NDJSON_VERSION, appVersion: env.appVersion, exportedAt: env.exportedAt }),
    line({ t: 'members', data: p.members }),
    line({ t: 'offeringTypes', data: p.offeringTypes }),
    ...Object.entries(p.auditLogsByYear).map(([year, data]) => line({ t: 'audit', year, data })),
    ...[...byMonth].sort(([a], [b]) => (a < b ? -1 : 1)).map(([ym, data]) => line({ t: 'donations', ym, data })),
    line({ t: 'end' }),
  ]);
  return { name: 'backup.json', stream: () => blob.stream() };
}

/** 파일을 줄 단위로 읽습니다(.gz는 압축을 풂). 각 줄은 끝의 줄바꿈 문자를 포함합니다. */
export async function* readFileLines(file: ReadableBackup): AsyncGenerator<string> {
  let stream: ReadableStream<Uint8Array> = file.stream() as ReadableStream<Uint8Array>;
  if (/\.gz$/i.test(file.name ?? '')) stream = stream.pipeThrough(new DecompressionStream('gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  const reader = stream.pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>).getReader();
  // 줄바꿈은 새로 받은 조각에서만 찾고, 줄의 조각들은 모아 두었다가 한 번에 합칩니다
  // (한 줄이 한 달치라 수 MB여서, 받을 때마다 이어 붙인 전체에서 찾으면 압축 파일처럼 조각이 작을 때 크게 느려짐).
  let parts: string[] = [];
  let size = 0; // 모으고 있는 줄의 길이
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      let start = 0;
      for (let nl = value.indexOf('\n'); nl >= 0; nl = value.indexOf('\n', start)) {
        if (size + nl + 1 - start > MAX_LINE_CHARS) throw new Error(TOO_LONG);
        parts.push(value.slice(start, nl + 1));
        yield parts.join('');
        parts = [];
        size = 0;
        start = nl + 1;
      }
      if (start < value.length) {
        size += value.length - start;
        if (size > MAX_LINE_CHARS) throw new Error(TOO_LONG);
        parts.push(value.slice(start));
      }
    }
    if (parts.length) yield parts.join('');
  } finally {
    await reader.cancel().catch(() => undefined); // 중간에 멈춰도 파일 읽기를 정리합니다.
  }
}

/**
 * 줄 단위 형식(v3 이상) 백업인지: 앞부분만 읽어 확인합니다. 예전 형식은 파일 전체가 한 줄이라, 첫 줄을 읽으면 파일을 통째로 읽게 됩니다.
 */
export async function isNdjsonFile(file: ReadableBackup): Promise<boolean> {
  let stream: ReadableStream<Uint8Array> = file.stream() as ReadableStream<Uint8Array>;
  if (/\.gz$/i.test(file.name ?? '')) stream = stream.pipeThrough(new DecompressionStream('gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  const reader = stream.getReader();
  try {
    const head: number[] = [];
    while (head.length < NDJSON_PREFIX.length) {
      const { value, done } = await reader.read();
      if (done) break;
      head.push(...value.subarray(0, NDJSON_PREFIX.length - head.length));
    }
    return new TextDecoder().decode(new Uint8Array(head)).startsWith(NDJSON_PREFIX);
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export interface BackupScan {
  appVersion?: string;
  exportedAt?: string;
  members: Member[];
  offeringTypes: OfferingType[];
  /** 연도 → 헌금 건수(이력만 있는 연도는 0) */
  yearCounts: Record<string, number>;
  /** 연도 → 헌금이 있는 달 수(복원 진행 표시용) */
  monthCounts: Record<string, number>;
  /** 검사한 파일 끝 줄의 체크섬. 복원할 때 다시 읽은 내용이 검사한 파일과 같은지 맞춰 봅니다(예전 한 덩어리 백업은 없음). */
  sha256?: string;
}

type ScanResult = ({ ok: true } & BackupScan) | { ok: false; error: string };

const bad = (error: string): ScanResult => ({ ok: false, error });
const parse = (line: string): Record<string, unknown> | null => {
  try {
    const o: unknown = JSON.parse(line);
    return typeof o === 'object' && o !== null && !Array.isArray(o) ? (o as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/** 머리·끝 줄이 아닌 줄의 형식 검사. 검사(scanBackupFile)와 복원(restoreFromFile)이 같은 규칙을 씁니다. 틀리면 사유를 돌려줍니다. */
function lineError(o: Record<string, unknown>): string | null {
  if (o.t === 'members') return Array.isArray(o.data) && o.data.every(isMember) ? null : '성도 명단 형식이 올바르지 않습니다.';
  if (o.t === 'offeringTypes') return Array.isArray(o.data) && o.data.every(isOfferingType) ? null : '헌금 종류 형식이 올바르지 않습니다.';
  if (o.t === 'donations') {
    const ym = o.ym;
    if (typeof ym !== 'string' || !MONTH_RE.test(ym) || !Array.isArray(o.data) || !o.data.every(isDonation)) return `${String(ym)} 헌금 내역 형식이 올바르지 않습니다.`;
    if (o.data.some((d: Donation) => d.date.slice(0, 7) !== ym)) return `${ym} 월에 다른 달 내역이 섞여 있습니다.`;
  } else if (o.t === 'audit') {
    const y = o.year;
    if (typeof y !== 'string' || !/^\d{4}$/.test(y) || !Array.isArray(o.data) || !o.data.every(isAuditLike)) return `${String(y)}년 감사 로그 형식이 올바르지 않습니다.`;
  }
  return null;
}

/** hashChecked: 체크섬을 이미 확인했으면(데스크톱 main) 다시 계산하지 않고 형식만 검사합니다. onMonth(확인한 달 수): 진행 표시용 */
export async function scanBackupFile(file: ReadableBackup, opts: { hashChecked?: boolean; onMonth?: (n: number) => void } = {}): Promise<ScanResult> {
  const hash = new Sha256();
  const enc = new TextEncoder();
  const scan: BackupScan = { members: [], offeringTypes: [], yearCounts: {}, monthCounts: {} };
  let first = true;
  let ended = false;
  let months = 0;
  for await (const line of readFileLines(file)) {
    if (ended) return bad('백업 파일 끝 표시 뒤에 내용이 더 있습니다.');
    if (!line.endsWith('\n')) return bad('백업 파일이 끝까지 저장되지 않았습니다.');
    const o = parse(line);
    if (!o) return bad('JSON 파일을 읽을 수 없습니다.');
    if (o.t === 'end') {
      if (!opts.hashChecked && hash.digestHex() !== o.sha256) return bad('무결성 검증 실패: 파일이 손상되었거나 변조되었습니다.');
      if (typeof o.sha256 === 'string') scan.sha256 = o.sha256;
      ended = true;
      continue;
    }
    if (!opts.hashChecked) hash.update(enc.encode(line));
    if (first) {
      first = false;
      if (typeof o.ndjson !== 'number' || o.ndjson > NDJSON_VERSION) return bad('이 앱이 읽을 수 없는 백업 형식입니다. 앱을 업데이트하세요.');
      if (typeof o.appVersion === 'string') scan.appVersion = o.appVersion;
      if (typeof o.exportedAt === 'string') scan.exportedAt = o.exportedAt;
      continue;
    }
    const err = lineError(o);
    if (err) return bad(err);
    if (o.t === 'members') {
      scan.members = stripBirthDate(o.data as Member[]).members; // 옛 백업의 생년월일은 가져오지 않습니다.
    } else if (o.t === 'offeringTypes') {
      scan.offeringTypes = o.data as OfferingType[];
    } else if (o.t === 'donations') {
      const ym = o.ym as string;
      scan.yearCounts[ym.slice(0, 4)] = (scan.yearCounts[ym.slice(0, 4)] ?? 0) + (o.data as Donation[]).length;
      scan.monthCounts[ym.slice(0, 4)] = (scan.monthCounts[ym.slice(0, 4)] ?? 0) + 1;
      opts.onMonth?.(++months);
    } else if (o.t === 'audit') {
      scan.yearCounts[o.year as string] ??= 0;
    }
  }
  if (first) return bad('빈 백업 파일입니다.');
  if (!ended) return bad('백업 파일이 끝까지 저장되지 않았습니다(끝 표시가 없음).');
  return { ok: true, ...scan };
}

/** 복원 창의 연도 목록(오래된 해부터). 헌금 없이 이력만 있는 해도 넣습니다: 전체 복원은 이력을 모두 지운 뒤 이 목록의 해만 다시 쓰므로, 빠지면 그 해 이력이 사라집니다. */
export const yearRowsOf = (scan: Pick<BackupScan, 'yearCounts'>): { year: string; count: number }[] =>
  Object.keys(scan.yearCounts)
    .sort()
    .map((year) => ({ year, count: scan.yearCounts[year] }));

export interface RestoreMarker {
  startedAt: string;
  years: string[];
  /** 시연 데이터 생성이 끝나지 않았을 때 'demo'(없으면 복원) */
  kind?: 'demo';
}

/** 복원이 끝나지 않은 동안 자동 백업이 멈춰 있음을 알리는 문구(시작할 때의 안내와 복원 결과 안내가 함께 씀) */
export const unfinishedNotice = (m: RestoreMarker): string =>
  `${m.years.length ? `${m.years.join(', ')}년은 일부만 복원되었을 수 있습니다. ` : ''}다시 복원을 마칠 때까지 자동 백업을 하지 않습니다. [전체 복원]을 하거나 해당 연도를 모두 [연도별 복원]하세요.`;

/** 이전 복원이 끝나지 않고 중단됐다면 그 정보, 아니면 null */
export const interruptedRestore = (): Promise<RestoreMarker | null> => getItem<RestoreMarker>(KEYS.restoreMarker);

/** 복원하며 새로 추가한 성도·헌금 종류 수 */
export interface RestoreResult {
  addedMembers: number;
  addedTypes: number;
  /** 백업 내용으로 덮어쓴 성도·헌금 종류 수(덮어쓰기를 고르지 않으면 0) */
  updatedMembers: number;
  updatedTypes: number;
}

const changedSince = (why: string) => new Error(`백업 파일이 확인한 뒤에 바뀌었거나 손상되었습니다(${why}). 백업 파일을 다시 골라 복원하세요.`);

/** 헌금·이력 줄의 연도(backupLines가 쓰는 줄 머리 그대로). 형식이 다르면 null이라 그 줄은 해석해서 판단합니다. */
const LINE_YEAR_RE = /^\{"t":"(?:donations","ym"|audit","year"):"(\d{4})/;

/** 복원 전에 보여 줄 합치기 계획(현재 성도·종류와 백업의 대응) */
export async function planFor(scan: Pick<BackupScan, 'members' | 'offeringTypes'>, overwriteMembers?: boolean): Promise<MergePlan> {
  const members = (await getItem<Member[]>(KEYS.members)) ?? [];
  const offeringTypes = (await getItem<OfferingType[]>(KEYS.offeringTypes)) ?? [];
  return planMerge({ members, offeringTypes }, scan, overwriteMembers);
}

/**
 * 검증을 마친 파일(scanBackupFile)에서 선택한 연도의 헌금·이력만 복원합니다(다른 연도는 그대로, 성도·헌금 종류는 합침).
 * 실패하면 '복원 중' 표시를 남긴 채 오류를 던집니다.
 */
export const restoreFromFile = (file: ReadableBackup, scan: BackupScan, years: readonly string[], overwrite?: RestoreOverwrite, full = false): Promise<RestoreResult> => {
  assertAllowed('backup:restore'); // 복원은 관리자만(복원으로 일괄 삭제 제한·연도 잠금이 우회되지 않게)
  return withRestoring(() => restoreFromFileNow(file, scan, years, overwrite, full));
};
/** full: 현재 성도·헌금 종류·모든 헌금·이력을 지우고 백업 내용으로 완전히 교체합니다(years는 백업의 모든 연도). */
async function restoreFromFileNow(file: ReadableBackup, scan: BackupScan, years: readonly string[], overwrite?: RestoreOverwrite, full = false): Promise<RestoreResult> {
  await assertNoDemo();
  const want = new Set(years);
  const plan = await planFor(scan, overwrite?.members);
  // 복원할 달 수(진행 표시용)는 검사(scanBackupFile) 때 센 값을 써서 파일을 따로 한 번 더 읽지 않습니다.
  const total = years.reduce((n, y) => n + (scan.monthCounts[y] ?? 0), 0);
  // 복원한 연도의 헌금 id(고른 연도의 id만 메모리에 둠, 전체 복원은 모으지 않음): 본문을 저장하며 모았다가, 마지막에 다른 연도로 옮겨진 같은 내역을 지웁니다.
  const ids = new Set<string>();
  let updated = { members: 0, types: 0 };
  let done = 0;
  setRestoreProgress({ done, total });
  // 시작: 표시를 남기고, 선택한 연도의 기존 헌금·이력을 지우며, 백업에만 있는 성도·종류를 추가합니다(한 트랜잭션).
  // 앞서 끊긴 복원이 있으면 그때 남은 연도를 이어 둡니다: 한 해만 복원하고 표시를 지우면 나머지 해가 반쪽인 채 자동 백업됩니다. 전체 복원은 모두 새로 쓰므로 잇지 않습니다.
  const prev = full ? null : await interruptedRestore();
  const left = (prev?.years ?? []).filter((y) => !want.has(y));
  await transact(async (read) => {
    const writes: Write[] = [{ key: KEYS.restoreMarker, value: { startedAt: new Date().toISOString(), years: [...left, ...years].sort() } satisfies RestoreMarker }];
    if (full) {
      writes.push(...(await wipeDonationsWrites()));
      for (const k of await listAuditKeys()) writes.push({ key: k, value: null });
      writes.push({ key: KEYS.members, value: scan.members }, { key: KEYS.offeringTypes, value: scan.offeringTypes });
      return { writes, result: undefined };
    }
    for (const ym of await listDonationMonths()) if (want.has(ym.slice(0, 4))) writes.push(monthWrite(ym, []));
    for (const k of await listAuditKeys()) if (want.has(AUDIT_KEY_RE.exec(k)![1])) writes.push({ key: k, value: null });
    const curMembers = (await read<Member[]>(KEYS.members)) ?? [];
    const curTypes = (await read<OfferingType[]>(KEYS.offeringTypes)) ?? [];
    const lists = restoredLists({ members: curMembers, offeringTypes: curTypes }, scan, plan, overwrite);
    updated = { members: lists.updatedMembers, types: lists.updatedTypes };
    if (plan.addMembers.length || lists.updatedMembers) writes.push({ key: KEYS.members, value: lists.members });
    if (plan.addTypes.length || lists.updatedTypes) writes.push({ key: KEYS.offeringTypes, value: lists.offeringTypes });
    return { writes, result: undefined };
  }, { ignoreYearLocks: true });
  // 본문: 달마다 따로 저장(한 달치만 메모리에 둠). 검사한 뒤 파일이 바뀌었을 수 있으므로 쓰는 줄은 다시 검사하고, 끝에서 체크섬을 검사 때 값과 맞춰 봅니다.
  // 틀리면 '복원 중' 표시를 남긴 채 멈춰, 다음 실행 때 중단된 복원으로 알립니다.
  const hash = scan.sha256 ? new Sha256() : null;
  const enc = new TextEncoder();
  let ended = false;
  for await (const line of readFileLines(file)) {
    if (ended) throw changedSince('끝 표시 뒤에 내용이 있음');
    // 선택하지 않은 연도의 달은 해석(JSON.parse)하지 않고 건너뜁니다(여러 해가 든 자동 백업에서 복원이 빨라짐).
    const lineYear = LINE_YEAR_RE.exec(line)?.[1];
    if (lineYear && !want.has(lineYear)) {
      hash?.update(enc.encode(line));
      continue;
    }
    const o = parse(line);
    if (!o) throw changedSince('읽을 수 없는 줄');
    if (o.t === 'end') {
      if (hash && (o.sha256 !== scan.sha256 || hash.digestHex() !== scan.sha256)) throw changedSince('체크섬이 다름');
      ended = true;
      continue;
    }
    hash?.update(enc.encode(line));
    const err = lineError(o);
    if (err) throw changedSince(err);
    if (o.t === 'donations' && typeof o.ym === 'string' && want.has(o.ym.slice(0, 4))) {
      if (!full) for (const d of o.data as Donation[]) ids.add(d.id); // 전체 복원은 처음에 모두 비웠으므로 다른 연도에 남은 내역이 없습니다.
      const write = monthWrite(o.ym, full ? (o.data as Donation[]) : remapDonations(o.data as Donation[], plan));
      await transact(async () => ({ writes: [write], result: undefined }), { ignoreYearLocks: true });
      setRestoreProgress({ done: ++done, total });
    } else if (o.t === 'audit' && typeof o.year === 'string' && want.has(o.year)) {
      const mapped = full ? fillReason(o.data as AuditLog[]) : remapAudits(fillReason(o.data as AuditLog[]), plan);
      const key = auditKey(o.year);
      if (mapped.length) await transact(async () => ({ writes: [{ key, value: mapped }], result: undefined }), { ignoreYearLocks: true });
    }
  }
  if (!ended) throw changedSince('끝 표시가 없음');
  // 끝: 다른 연도에 남은 같은 내역을 지우고 '복원 중' 표시를 내립니다(한 트랜잭션, 앞서 끊긴 복원의 다른 연도가 남았으면 그 연도만 남김). 중간에 꺼지면 표시가 남아 다시 복원하게 됩니다.
  // 잠근 연도의 내역은 지우지 않습니다(조작한 백업에 그 해의 id를 넣어 확인 창에 보이지 않게 지우는 것을 막음).
  const locked = (await getItem<Partial<AppSettings>>(KEYS.settings))?.lockedYears ?? [];
  const keep = new Set([...want, ...locked]);
  await transact(async () => ({ writes: [...(await strayRowWrites(ids, keep)), { key: KEYS.restoreMarker, value: prev && left.length ? ({ ...prev, years: left } satisfies RestoreMarker) : null }], result: undefined }), { ignoreYearLocks: true });
  if (full) return { addedMembers: scan.members.length, addedTypes: scan.offeringTypes.length, updatedMembers: 0, updatedTypes: 0 };
  return { addedMembers: plan.addMembers.length, addedTypes: plan.addTypes.length, updatedMembers: updated.members, updatedTypes: updated.types };
}
