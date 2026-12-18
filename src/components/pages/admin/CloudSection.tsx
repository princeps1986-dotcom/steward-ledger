import { useCloudSettings } from '../../../hooks/useCloudSettings';
import { Notice } from '../../shared/Notice';

/** [관리]의 보고서 클라우드 연결(관리자, PC앱). 상태와 동작은 useCloudSettings.ts */
export function CloudSection() {
  const c = useCloudSettings();
  if (!c.visible) return null;
  const saved = !!c.status?.configured;
  return (
    <section className="card space-y-3" aria-labelledby="cloud-title">
      <h2 id="cloud-title" className="text-base font-semibold">
        보고서 클라우드 연결 <span className="ml-1 text-xs font-normal text-gray-500">{saved ? '연결 정보 저장됨' : '아직 넣지 않음'}</span>
      </h2>
      <p className="text-sm text-gray-600">
        [보고서]의 [클라우드에 저장]이 주별·월별 보고서를 올릴 열람 웹사이트입니다. 올리기를 누를 때만 인터넷에 접속합니다. 값은 열람 웹사이트를 만든 사람(Cloudflare 설정)에게 받으세요.
      </p>
      <label className="block">
        <span className="label">열람 웹사이트 주소</span>
        <input className="input" placeholder="https://…workers.dev" value={c.form.endpoint} onChange={(e) => c.setField('endpoint', e.target.value)} />
      </label>
      <label className="block">
        <span className="label">서비스 토큰 ID (Client ID)</span>
        <input className="input" value={c.form.clientId} onChange={(e) => c.setField('clientId', e.target.value)} autoComplete="off" />
      </label>
      <label className="block">
        <span className="label">서비스 토큰 비밀값 (Client Secret)</span>
        <input
          className="input"
          type="password"
          placeholder={saved ? '저장됨 (바꿀 때나 주소의 사이트를 바꿀 때 넣으세요)' : ''}
          value={c.form.clientSecret}
          onChange={(e) => c.setField('clientSecret', e.target.value)}
          autoComplete="off"
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <button className="btn-primary" onClick={() => void c.save()} disabled={c.busy}>
          저장
        </button>
        <button className="btn" onClick={() => void c.check()} disabled={c.busy || !saved}>
          연결 확인
        </button>
      </div>
      <Notice message={c.message} />
    </section>
  );
}
