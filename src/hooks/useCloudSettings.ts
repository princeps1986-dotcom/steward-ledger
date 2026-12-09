import { useEffect, useState } from 'react';
import { allowed } from '../services/auth/access';
import { desktop, type CloudStatus } from '../services/desktopBridge';

type Msg = { kind: 'error' | 'info'; text: string } | null;

/** [설정 정보]의 클라우드 연결(관리자, PC앱): 열람 웹사이트 주소와 서비스 토큰. 비밀값은 저장 뒤 "저장됨"만 보입니다. */
export function useCloudSettings() {
  const visible = !!desktop() && allowed('accounts:manage');
  const [status, setStatus] = useState<CloudStatus | null>(null);
  const [form, setForm] = useState({ endpoint: '', clientId: '', clientSecret: '' });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Msg>(null);

  useEffect(() => {
    const api = desktop();
    if (!visible || !api) return;
    void api.cloudStatus().then((r) => {
      if ('error' in r) return setMessage({ kind: 'error', text: r.error });
      setStatus(r);
      setForm({ endpoint: r.endpoint, clientId: r.clientId, clientSecret: '' });
    });
  }, [visible]);

  async function run(fn: () => Promise<{ ok: true } | { error: string }>, done: string) {
    setBusy(true);
    setMessage(null);
    try {
      const r = await fn();
      setMessage('error' in r ? { kind: 'error', text: r.error } : { kind: 'info', text: done });
      return !('error' in r);
    } finally {
      setBusy(false);
    }
  }

  return {
    visible,
    status,
    form,
    setField: (k: keyof typeof form, v: string) => setForm((cur) => ({ ...cur, [k]: v })),
    busy,
    message,
    async save() {
      const api = desktop()!;
      if (await run(() => api.cloudSaveConfig(form), '클라우드 연결 정보를 저장했습니다. [연결 확인]으로 확인하세요.')) {
        const r = await api.cloudStatus();
        if (!('error' in r)) setStatus(r);
        setForm((cur) => ({ ...cur, clientSecret: '' }));
      }
    },
    check: () => run(() => desktop()!.cloudHealth(), '열람 웹사이트에 연결했습니다.'),
  };
}
