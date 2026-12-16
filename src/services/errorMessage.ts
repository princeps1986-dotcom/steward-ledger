import { StorageError } from './storage/storageErrors';

/** 잡은 오류를 화면에 보일 문구로 바꿉니다(Error면 그 문구, 아니면 문자열로). */
export const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * 화면이 쓸 값을 읽지 못했을 때 `.catch(reportReadFailure('무엇을'))`로 씁니다: 위쪽 빨간 안내(GlobalErrorBanner)로 알립니다.
 * 읽기 실패를 조용히 넘기면 화면에는 '없음'이나 '0건'으로 보이므로 `.catch(() => undefined)`로 버리지 않습니다.
 */
export const reportReadFailure =
  (what: string) =>
  (cause: unknown): void =>
    reportError(new StorageError('UNAVAILABLE', `${what} 불러오지 못했습니다. 화면이 비어 있거나 빠진 내용이 있을 수 있으니 앱을 껐다 다시 켜 주세요.`, cause));

/**
 * 처리되지 않은 오류를 사용자에게 보여 줄 한 줄 문구로 바꿉니다(무시할 오류는 null).
 * 저장소 오류(StorageError)는 이미 한글 안내이므로 그대로 쓰고, 그 밖의 오류는 일반 안내에 원인을 붙입니다.
 */
export function describeUnhandled(reason: unknown): string | null {
  const msg = reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : '';
  if (/ResizeObserver loop/i.test(msg)) return null; // 브라우저가 내는 무해한 경고
  if (reason instanceof StorageError) return reason.message;
  return `예기치 못한 오류가 발생했습니다. 방금 한 작업이 저장되지 않았을 수 있으니 확인해 주세요.${msg ? ` (${msg})` : ''}`;
}
