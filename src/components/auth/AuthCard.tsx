import type { ReactNode } from 'react';

/** 로그인 화면 입력칸·단추(노년층도 쓰기 쉽게 크게). 색은 테마 변수(gray·blue)를 따릅니다. */
export const FIELD =
  'h-12 w-full rounded-lg border border-gray-300 bg-white px-3.5 text-lg text-gray-900 outline-none transition-shadow focus:border-blue-600 focus:ring-4 focus:ring-blue-100';
export const MAIN_BUTTON = 'btn-primary h-12 w-full rounded-lg text-base font-semibold';
export const LINK_BUTTON = 'text-sm text-blue-700 underline-offset-2 hover:underline';
export const LABEL = 'mb-1.5 block text-sm font-medium text-gray-700';

/**
 * 로그인·가입·비밀번호·잠금 화면의 틀: 왼쪽은 장부 표지(테마의 짙은 색, 제본 실밥처럼 점선 테두리), 오른쪽은 흰 종이에 입력 양식.
 * 좁은 화면에서는 표지가 위쪽 띠로 바뀝니다. 표지는 꾸밈이라 화면 읽기에서는 건너뛰고, 제목(h1)은 오른쪽 양식에 있습니다.
 */
export function AuthCard({ title, lead, children }: { title: string; lead?: ReactNode; children: ReactNode }) {
  return (
    <main className="flex min-h-screen break-keep items-center justify-center bg-[var(--app-bg)] p-4">
      <div className="flex w-[48rem] max-w-full overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-xl max-sm:flex-col">
        <aside aria-hidden="true" className="relative flex w-56 shrink-0 flex-col justify-between gap-6 bg-slate-900 p-8 text-slate-300 print:hidden max-sm:w-full max-sm:flex-row max-sm:items-end max-sm:p-6">
          <span className="pointer-events-none absolute inset-2.5 rounded-xl border border-dashed border-slate-300/40" />
          <div className="relative">
            <p className="text-[2.5rem] font-bold leading-[1.1] tracking-tight text-white max-sm:text-3xl">
              청지기
              <br />
              장부
            </p>
            <div className="mt-4 h-1 w-12 border-y border-slate-300/70" />
          </div>
          <p className="relative text-sm leading-relaxed">
            교회 헌금 기록
            <br />
            자료는 이 PC 안에만 둡니다
          </p>
        </aside>
        <section className="min-w-0 flex-1 px-8 py-10 sm:px-11">
          <h1 className="text-2xl font-bold text-gray-900">{title}</h1>
          {lead ? <div className="mt-2 text-[0.95rem] leading-relaxed text-gray-600">{lead}</div> : null}
          <div className="mt-7">{children}</div>
        </section>
      </div>
    </main>
  );
}

/** 칸 바로 아래 오류 문구(화면 읽기 프로그램이 바로 읽음) */
export function FieldError({ text }: { text: string | null }) {
  return text ? (
    <p role="alert" className="mt-2 text-sm font-medium text-red-700">
      {text}
    </p>
  ) : null;
}
