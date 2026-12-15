import { useEffect, useState } from 'react';
import { desktop } from '../../../services/desktopBridge';
import { Notice } from '../../shared/Notice';

type Msg = { kind: 'error' | 'info'; text: string } | null;

/**
 * [관리]의 이메일 본인 확인 목록(관리자, PC앱): 가입 승인·계정 삭제 때 Cloudflare 확인 목록을 고칠 API 토큰.
 * 이 앱에 목록 설정(electron/authConfig.cjs)이 없으면 보이지 않습니다. 토큰은 main이 잠가 두고 다시 보여 주지 않습니다.
 */
export function VerifyListSection() {
  const [status, setStatus] = useState<{ ready: boolean; configured: boolean } | null>(null);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Msg>(null);

  useEffect(() => {
    void desktop()
      ?.verifyListStatus()
      .then((r) => ('error' in r ? setMessage({ kind: 'error', text: r.error }) : setStatus(r)));
  }, []);

  if (!status?.ready) return message ? <Notice message={message} /> : null;
  async function save() {
    setBusy(true);
    setMessage(null);
    const api = desktop()!;
    const r = await api.verifyListSaveToken(token);
    setBusy(false);
    if ('error' in r) {
      // 토큰은 저장됐고 기존 계정 넣기만 실패했을 수 있으므로 표시를 다시 읽습니다.
      const now = await api.verifyListStatus();
      if (!('error' in now)) setStatus(now);
      return setMessage({ kind: 'error', text: r.error });
    }
    setToken('');
    setStatus({ ready: true, configured: true });
    const filled = r.added ? ` 기존 계정 ${r.added}명을 확인 목록에 넣었습니다.` : '';
    setMessage({ kind: 'info', text: `토큰을 저장했습니다.${filled} 이제 가입을 승인하면 확인 목록에 들어갑니다.` });
  }
  return (
    <section className="card space-y-3" aria-labelledby="verify-list-title">
      <h2 id="verify-list-title" className="text-base font-semibold">
        이메일 본인 확인 목록 <span className="ml-1 text-xs font-normal text-gray-500">{status.configured ? '토큰 저장됨' : '아직 넣지 않음'}</span>
      </h2>
      <p className="text-sm text-gray-600">
        가입을 [승인]하거나 사용 중지한 계정을 [다시 사용]하면 그 이메일을 Cloudflare 본인 확인 목록에 넣고, 계정을 [삭제]하면 뺍니다. 목록에 있어야 [이메일로 본인 확인]으로 비밀번호를 만들거나 다시 정할 수 있습니다. Cloudflare에서 만든 API 토큰(Zero Trust 편집 권한)을 넣으세요.
      </p>
      <label className="block">
        <span className="label">Cloudflare API 토큰</span>
        <input
          className="input"
          type="password"
          placeholder={status.configured ? '저장됨 (바꿀 때만 넣으세요)' : ''}
          value={token}
          onChange={(e) => setToken(e.target.value)}
          autoComplete="off"
        />
      </label>
      <button className="btn-primary" onClick={() => void save()} disabled={busy || !token.trim()}>
        저장
      </button>
      <Notice message={message} />
    </section>
  );
}
