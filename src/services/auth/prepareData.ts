// 로그인 직후 저장 데이터를 열 준비: main에 장부 저장소(암호화 SQLite)를 열게 하고, 예전 저장소(IndexedDB)에 데이터가 남아 있으면 옮깁니다.
// 이 일이 끝나기 전에는 앱 화면과 저장소를 그리지 않습니다(AuthGate).
import { backupLines, hasAnyData } from '../backup/backupService';
import type { DesktopApi } from '../desktopBridge';
import { messageOf } from '../errorMessage';
import { can, type Role } from './roles';
import { deleteLegacyStorage, legacyHasRows, legacyStorageExists, migrateFromIndexedDb } from '../storage/migrateFromIndexedDb';
import { callLedger } from '../storage/storageService';

/** keyLost: 열쇠를 풀 수 없는데 저장소에 데이터가 있어 자동으로 새로 시작할 수 없음(사용자가 새로 시작을 고르거나 수동 백업 복원) */
export type PrepareOutcome = { ok: true } | { ok: false; keyLost: boolean; error: string };

export const KEY_MISMATCH = '데이터 열쇠가 저장된 데이터와 맞지 않습니다(열쇠 파일이 지워졌거나 바뀌었습니다).';

/** 옮긴 뒤 이 PC의 키로 자동 백업을 하나 만듭니다(예전 저장소를 지우기 전 안전장치). 만들었거나 담을 데이터가 없으면 true */
async function backupAfterMigration(api: DesktopApi): Promise<boolean> {
  if (!(await hasAnyData())) return true;
  const id = await api.backupBegin({ kind: 'close' });
  if (id === null) return false;
  try {
    for await (const line of backupLines()) await api.backupWrite(id, line);
    await api.backupEnd(id);
    return true;
  } catch {
    await api.backupAbort(id).catch(() => undefined);
    return false;
  }
}

/** 옮기기가 끝난 예전 저장소를, 백업을 만든 뒤 지웁니다. 백업이 안 되면 다음 로그인 때 다시 시도합니다(데이터는 새 저장소에 이미 있음). */
async function retireLegacyStorage(api: DesktopApi): Promise<void> {
  if (!(await legacyStorageExists())) return;
  if (await backupAfterMigration(api)) await deleteLegacyStorage();
}

async function dataKeyOf(api: DesktopApi): Promise<string> {
  const r = await api.dataKey();
  if ('error' in r) throw new Error(r.error);
  return r.key;
}

export async function prepareData(api: DesktopApi, onProgress?: (done: number, total: number) => void): Promise<PrepareOutcome> {
  try {
    const r = await api.ledgerOpen();
    if ('error' in r) {
      if (r.code === 'KEY_MISMATCH') return { ok: false, keyLost: true, error: KEY_MISMATCH };
      if (r.code !== 'DATA_KEY_UNREADABLE') return { ok: false, keyLost: false, error: r.error };
      // 새 열쇠를 만들면 기존 데이터를 영구히 열 수 없으므로, 저장소가 비어 있을 때만 자동으로 새로 시작합니다(main이 관리자만 허용).
      if (r.hasData || (await legacyHasRows())) return { ok: false, keyLost: true, error: r.error };
      const rep = await api.ledgerStartOver();
      if ('error' in rep) return { ok: false, keyLost: false, error: rep.error };
      if (await legacyStorageExists()) await deleteLegacyStorage(); // 데이터 행이 없는 빈 껍데기
    }
    await migrateFromIndexedDb(callLedger, () => dataKeyOf(api), onProgress);
    await retireLegacyStorage(api).catch(() => undefined); // 실패해도 앱은 열고 다음 로그인 때 다시
    return { ok: true };
  } catch (e) {
    return { ok: false, keyLost: (e as { code?: string }).code === 'LEGACY_KEY_MISMATCH', error: messageOf(e) };
  }
}

/**
 * 열쇠를 잃어 열 수 없는 데이터를 치우고 새로 시작합니다(수동 백업이 있어야 되살릴 수 있음). 호출 전에 사용자 확인이 필요합니다.
 * 관리자(data:reset)만 할 수 있고, main이 저장소 파일을 지우지 않고 .old로 남긴 뒤 빈 저장소를 엽니다(지금 열쇠로 열리는 파일이면 거절).
 * 풀 수 없는 예전 저장소(IndexedDB)는 지웁니다.
 */
export async function startOver(api: DesktopApi, role: Role | null | undefined, onProgress?: (done: number, total: number) => void): Promise<PrepareOutcome> {
  const refuse = (error: string): PrepareOutcome => ({ ok: false, keyLost: true, error });
  if (!can(role, 'data:reset')) return refuse('모든 데이터를 지우는 일은 관리자만 할 수 있습니다.');
  try {
    const rep = await api.ledgerStartOver();
    const legacy = await legacyStorageExists();
    // 저장소는 멀쩡한데 예전 저장소만 풀 수 없으면(옮기기 전에 열쇠를 잃음) 예전 저장소만 지웁니다.
    if ('error' in rep && !legacy) return refuse(rep.error);
    if (legacy) await deleteLegacyStorage();
  } catch (e) {
    return refuse(messageOf(e));
  }
  return prepareData(api, onProgress);
}
