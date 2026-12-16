import { memo } from 'react';
import { useDailyTotals } from '../../../hooks/useDailyTotals';
import { formatNumber, formatWon } from '../../../services/domain/amount';
import { DateText } from '../../shared/DateText';
import { KoreanAmount } from './AmountRow';

/** 선택일 합계 대조 (입력 칸 변경에는 리렌더되지 않도록 별도 컴포넌트로 분리) */
export const DailyTotalsBar = memo(function DailyTotalsBar({ date, flashKey = 0 }: { date: string; flashKey?: number }) {
  const t = useDailyTotals(date);
  return (
    <section className="card grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_15rem]">
      <div className="space-y-2">
        {/* flashKey가 바뀔 때(저장 성공) 합계 영역이 잠깐 강조됩니다. */}
        <div key={flashKey} className={`rounded px-1 ${flashKey > 0 ? 'flash-save' : ''}`}>
          <div className="text-xs text-gray-500"><DateText date={date} /> 입력 합계</div>
          {t.failed ? (
            <div role="alert" className="flex items-center gap-2 text-sm font-semibold text-red-700">
              이 달 내역을 불러오지 못했습니다.
              <button type="button" className="btn px-2 py-0.5 text-xs" onClick={t.retry}>
                다시 불러오기
              </button>
            </div>
          ) : (
            <div className="flex items-baseline gap-2">
              <span className="text-xl font-bold">{formatWon(t.total)}</span>
              <span className="text-xs text-gray-500">{formatNumber(t.count)}건</span>
            </div>
          )}
        </div>
        {t.rows.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {t.rows.map((r) => (
              <span key={r.id} className="rounded bg-gray-100 px-2 py-1 text-xs">
                {r.name} <b>{formatNumber(r.amount)}</b>
              </span>
            ))}
          </div>
        ) : null}
      </div>

      {/* 현금 대조: 직접 센 현금과 입력 합계를 비교합니다(저장하지 않고, 날짜를 바꾸면 지워짐). */}
      <div className="rounded border border-gray-200 bg-gray-50 p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-sm font-semibold text-gray-700">현금 대조</span>
          <kbd className="rounded border border-gray-300 bg-white px-1.5 text-xs text-gray-600">F4</kbd>
        </div>
        <label htmlFor="cash-count-input" className="label">현금 계수 금액</label>
        <input
          className="input text-right tabular-nums"
          inputMode="numeric"
          id="cash-count-input"
          value={t.cashInput}
          onChange={(e) => t.onCashChange(e.target.value)}
          onKeyDown={(e) => {
            // Enter: 계수 입력을 마치고 성도 검색으로 돌아갑니다.
            if (e.key === 'Enter') document.getElementById('member-search-input')?.focus();
          }}
          placeholder="직접 센 금액"
        />
        <KoreanAmount value={t.cashInput} />
        <div className="mt-2 text-sm" aria-live="polite">
          {t.cashProblem ? <p className="mb-1 text-xs text-red-700">{t.cashProblem}</p> : null}
          {t.diff === null ? (
            <span className="text-xs text-gray-500">센 금액과 입력 합계를 비교합니다.</span>
          ) : t.matched ? (
            <span className="inline-block rounded bg-emerald-100 px-2 py-1 font-semibold text-emerald-700">✓ 입력 합계와 일치</span>
          ) : (
            <span className="inline-block rounded bg-red-100 px-2 py-1 font-semibold text-red-700">
              차액 {t.diff > 0 ? '+' : ''}
              {formatNumber(t.diff)}원 <span className="font-normal">({t.diff > 0 ? '센 현금이 더 많음' : '센 현금이 더 적음'})</span>
            </span>
          )}
        </div>
      </div>
    </section>
  );
});
