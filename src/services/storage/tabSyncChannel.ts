// BroadcastChannel 기반 다중 창 동기화. 같은 객체에는 메시지가 돌아오지 않으므로 자기 변경은 수신되지 않습니다.
type Listener = (keys: string[]) => void;

const CHANNEL = 'church-offering-ledger-sync';
const channel: BroadcastChannel | null = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHANNEL) : null;
const listeners = new Set<Listener>();

channel?.addEventListener('message', (ev: MessageEvent<{ type: string; keys: string[] }>) => {
  if (ev.data?.type === 'changed' && Array.isArray(ev.data.keys)) {
    for (const l of listeners) l(ev.data.keys);
  }
});

const local = new Set<Listener>();
/** 바뀐 키를 다른 창과, 이 창의 subscribeCommits에 알립니다. */
export function broadcastChanged(keys: string[]): void {
  for (const l of local) l(keys);
  channel?.postMessage({ type: 'changed', keys });
}

/** 이 창에서 저장이 끝날 때마다 바뀐 키를 받습니다. 저장된 상태를 화면에 베껴 두지 않고 바뀔 때 다시 읽는 데 씁니다(useStored). */
export function subscribeCommits(listener: Listener): () => void {
  local.add(listener);
  return () => void local.delete(listener);
}

export function subscribeExternalChanges(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
