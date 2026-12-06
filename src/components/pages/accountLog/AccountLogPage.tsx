import { useEffect, useMemo, useState } from 'react';
import { usePaging } from '../../../hooks/usePaging';
import { formatDateTime } from '../../../services/domain/dates';
import { ACCOUNT_LOG_KINDS, KIND_LABEL, filterAccountLog, kindOf } from '../../../services/domain/accountLog';
import { desktop, type AccountLogEntry, type AccountLogKind } from '../../../services/desktopBridge';
import { Notice } from '../../shared/Notice';
import { Pager } from '../../shared/Pager';

const PAGE_SIZE = 100;
const KIND_COLOR: Record<AccountLogKind, string> = {
  login: 'bg-gray-100 text-gray-700',
  signup: 'bg-green-100 text-green-800',
  password: 'bg-amber-100 text-amber-800',
  role: 'bg-blue-100 text-blue-800',
  other: 'bg-slate-100 text-slate-600',
};

/** 찾은 글자를 <mark>로 강조(대소문자 무시) */
function Highlight({ text, query }: { text: string; query: string }) {
  const q = query.trim();
  if (!q) return <>{text}</>;
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, i)}
      <mark className="rounded bg-yellow-200 px-0.5 text-inherit">{text.slice(i, i + q.length)}</mark>
      {text.slice(i + q.length)}
    </>
  );
}

/** 관리자 전용 [계정 기록](PC앱): 로그인·가입·비밀번호·권한 변경 기록. 최근 것이 위, 100건씩, 구분 칩과 검색. main이 최대 2,000건을 보관합니다. */
export function AccountLogPage() {
  const [log, setLog] = useState<AccountLogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<AccountLogKind | 'all'>('all');
  const [query, setQuery] = useState('');

  useEffect(() => {
    const api = desktop();
    if (!api) return;
    api
      .usersLog()
      .then((r) => ('error' in r ? setError(r.error) : setLog([...r.log].reverse())))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  const shown = useMemo(() => filterAccountLog(log, kind, query, formatDateTime), [log, kind, query]);
  const paging = usePaging(shown.length, PAGE_SIZE, `${kind}|${query}`);
  const chip = (on: boolean) => `h-8 rounded-full border px-3 text-sm ${on ? 'border-blue-600 bg-blue-600 text-white' : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'}`;

  return (
    <div className="mx-auto max-w-5xl space-y-3">
      <Notice message={error ? { kind: 'error', text: error } : null} />
      <section className="card space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="구분">
            <button type="button" className={chip(kind === 'all')} aria-pressed={kind === 'all'} onClick={() => setKind('all')}>
              전체
            </button>
            {ACCOUNT_LOG_KINDS.map((k) => (
              <button key={k.key} type="button" className={chip(kind === k.key)} aria-pressed={kind === k.key} onClick={() => setKind(k.key)}>
                {k.label}
              </button>
            ))}
          </div>
          <input type="search" className="input ml-auto h-8 w-60 py-0 text-sm" placeholder="일시·사람·내용 찾기" aria-label="기록 찾기" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <p className="text-sm text-gray-600" role="status">
          {kind === 'all' && !query.trim() ? `전체 ${log.length}건` : `조건에 맞는 ${shown.length}건 (전체 ${log.length}건)`}
        </p>
        {shown.length === 0 ? (
          <p className="py-6 text-center text-sm text-gray-500">{log.length ? '찾는 기록이 없습니다.' : '아직 기록이 없습니다.'}</p>
        ) : (
          <>
            <div ref={paging.scrollRef}>
              <table className="w-full">
                <thead>
                  <tr>
                    <th className="th w-44">일시</th>
                    <th className="th w-24">구분</th>
                    <th className="th">사람</th>
                    <th className="th">내용</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.slice(paging.from, paging.to).map((e, i) => {
                    const k = kindOf(e);
                    return (
                      <tr key={`${e.at}-${paging.from + i}`}>
                        <td className="td whitespace-nowrap">
                          <Highlight text={formatDateTime(e.at)} query={query} />
                        </td>
                        <td className="td">
                          <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${KIND_COLOR[k]}`}>{KIND_LABEL[k]}</span>
                        </td>
                        <td className="td">
                          <Highlight text={e.who} query={query} />
                        </td>
                        <td className="td">
                          <Highlight text={e.text} query={query} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pager paging={paging} />
          </>
        )}
      </section>
    </div>
  );
}
