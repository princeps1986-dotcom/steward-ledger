import { useRef } from 'react';
import type { useSettingsPage } from '../../../hooks/useSettingsPage';
import { ConfirmFooter } from '../../shared/ConfirmFooter';
import { Modal } from '../../shared/Modal';

/** [백업 파일 복원] 단추와 복원 창들(방법 선택·확인·암호). 관리자에게만 보입니다. 상태와 동작은 useRestore.ts */
export function RestoreControls({ s }: { s: ReturnType<typeof useSettingsPage> }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const singleRestoreYear = s.restoreYearOptions.length === 1;
  return (
    <>
      <button className="btn" onClick={s.openRestoreChoice} disabled={s.busy || s.backupBlocked}>
        백업 파일 복원
      </button>
      <input ref={fileRef} type="file" accept=".slbk,.json,.gz,application/json" className="hidden" disabled={s.backupBlocked} onChange={(e) => void s.onRestoreFile(e)} />

      <Modal
        open={s.restoreChoiceOpen}
        onClose={s.closeRestoreChoice}
        title="복원 방법을 선택하세요"
        description="전체 복원 또는 연도별 복원 중 하나를 고릅니다."
        footer={
          <button className="btn" onClick={s.closeRestoreChoice}>
            취소
          </button>
        }
      >
        <div className="space-y-3 text-sm">
          <div className="flex items-start gap-3">
          <button className="btn-primary w-28 shrink-0" onClick={() => void s.startFullRestore()} disabled={!s.autoPicked}>
            전체 복원
          </button>
          {s.autoPicked ? (
            <div className="space-y-1 text-gray-600">
              <label className="flex flex-wrap items-center gap-2">
                백업 일시
                <select className="input w-56" value={s.autoPicked} onChange={(e) => s.setAutoPick(e.target.value)}>
                  {s.autoBackups?.map((b, i) => (
                    <option key={b.path} value={b.path}>
                      {b.label}
                      {i === 0 ? ' (가장 최근)' : ''}
                    </option>
                  ))}
                </select>
              </label>
              <p>
                현재 성도·헌금·이력을 <b className="text-red-700">모두 지우고</b> 이 백업으로 바꿉니다. 실수로 지운 뒤 앱을 닫았다면 그 전 날짜를 고르세요.
              </p>
            </div>
          ) : (
            <p className="text-gray-600">
              {!s.isDesktop
                ? '자동 백업은 PC(데스크톱 앱)에서만 쓸 수 있습니다.'
                : s.autoFailed
                  ? '자동 백업 폴더를 읽지 못했습니다. 잠시 뒤 다시 열어 보세요.'
                  : s.autoBackups
                  ? '앱을 닫을 때 저장된 전체 자동 백업 파일이 없습니다.'
                  : '자동 백업 파일을 찾는 중…'}
            </p>
          )}
          </div>
          <div className="flex items-start gap-3">
          <button
            className="btn w-28 shrink-0"
            onClick={() => {
              s.closeRestoreChoice();
              fileRef.current?.click();
            }}
          >
            연도별 복원
          </button>
          <p className="text-gray-600">파일 안의 연도 하나만 복원합니다.</p>
          </div>
        </div>
      </Modal>

      <Modal
        open={!!s.restore}
        onClose={s.cancelRestore}
        title={s.restore?.full ? '전체 복원할까요?' : singleRestoreYear ? `${s.restoreYear}년 백업 파일을 복원할까요?` : '백업 파일 복원할까요?'}
        description={s.restore?.full ? '현재 모든 데이터가 백업 시점으로 바뀝니다. 잠긴 연도도 바뀝니다.' : singleRestoreYear ? `이 파일에는 ${s.restoreYear}년 내역만 들어 있습니다. 잠긴 연도도 바뀝니다.` : '복원할 연도를 선택하세요. 잠긴 연도도 바뀝니다.'}
        footer={
          <ConfirmFooter
            onCancel={s.cancelRestore}
            onConfirm={s.confirmRestore}
            tone="danger"
            confirmDisabled={s.busy || (!s.restore?.full && !s.restoreYear)}
            confirmLabel={s.restore?.full ? '전체 복원' : singleRestoreYear ? `${s.restoreYear}년 복원` : '복원'}
          />
        }
      >
        <div className="space-y-2 text-sm">
          <p>
            파일: <b>{s.restore?.fileName}</b>
          </p>
          <p>{s.restore?.summary}</p>
          {s.restore?.mergeNotice ? <p className="rounded bg-blue-50 p-2 text-xs text-blue-800">{s.restore.mergeNotice}</p> : null}
          {s.restore?.full ? (
            <div className="rounded-md border-2 border-red-600 bg-red-50 p-3 text-red-900">
              <p className="font-bold">현재 성도·헌금 종류·헌금 내역·수정·삭제 이력이 모두 삭제되고, 이 백업 시점의 내용으로 바뀝니다.</p>
              <p className="mt-1">백업 이후에 입력한 내용은 <b>복구할 수 없습니다</b>. 백업에 없는 연도도 삭제됩니다.</p>
            </div>
          ) : null}
          {!s.restore?.full ? (<>
          {/* 연도가 하나뿐인 파일(직접 만든 연도 백업)은 고를 것이 없으므로 선택 상자 대신 그 연도를 보여 줍니다. */}
          {singleRestoreYear ? (
            <p className="rounded border border-gray-200 p-2">
              복원할 연도: <b>{s.restoreYear}년</b> ({s.restoreYearOptions[0].count.toLocaleString('ko-KR')}건)
            </p>
          ) : (
          <div className="flex flex-wrap items-center gap-2 rounded border border-gray-200 p-2">
            <label className="text-gray-600" htmlFor="restore-year">
              복원할 연도
            </label>
            <select id="restore-year" className="input w-44" value={s.restoreYear} onChange={(e) => s.setRestoreYear(e.target.value)} disabled={s.restoreYearOptions.length === 0}>
              {s.restoreYearOptions.length === 0 ? <option value="">연도 없음</option> : null}
              {s.restoreYearOptions.map((y) => (
                <option key={y.year} value={y.year}>
                  {y.year}년 ({y.count.toLocaleString('ko-KR')}건)
                </option>
              ))}
            </select>
          </div>
          )}
          {s.restoreYear ? (
            <p>
              {s.currentYearCount === null ? (
                '현재 건수 확인 중…'
              ) : (
                <>
                  현재 {s.restoreYear}년 <b>{s.currentYearCount.toLocaleString('ko-KR')}건</b> → 백업{' '}
                  <b>{(s.restoreYearOptions.find((r) => r.year === s.restoreYear)?.count ?? 0).toLocaleString('ko-KR')}건</b>으로 바뀝니다.
                </>
              )}
            </p>
          ) : null}
          <p className="text-gray-600">
            {s.restoreYearOptions.length === 0 ? (
              '이 백업 파일에는 복원할 헌금 내역(연도)이 없어 복원할 수 없습니다.'
            ) : (
              <>
                <b className="text-red-700 underline">{singleRestoreYear ? `${s.restoreYear}년` : '선택한 연도'}</b>의 헌금과 수정·삭제 이력만 백업 내용으로 바뀝니다.<br/>다른 연도는 그대로이며, 성도·헌금 종류는 지우지 않고 백업에만 있는 항목을 추가합니다.<br/>(아래에서 덮어쓰기를 고르면 같은 항목도 백업 내용으로 바뀝니다).
              </>
            )}
          </p>
          {s.restoreYearOptions.length > 0 ? (
            <div className="space-y-1">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={!!s.restoreOverwrite.members} disabled={s.busy} onChange={(e) => s.setRestoreOverwrite((o) => ({ ...o, members: e.target.checked }))} />
                성도 정보도 백업 내용으로 덮어쓰기
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={!!s.restoreOverwrite.types} disabled={s.busy} onChange={(e) => s.setRestoreOverwrite((o) => ({ ...o, types: e.target.checked }))} />
                헌금 종류도 백업 내용으로 덮어쓰기
              </label>
            </div>
          ) : null}
          </>) : null}
          {s.restore?.migratedFrom ? <p className="text-amber-700">구버전(v{s.restore.migratedFrom}) 백업입니다. v2 형식으로 자동 변환됩니다.</p> : null}
          <p className="text-gray-600">무결성 검증을 통과했습니다.</p>
        </div>
      </Modal>

      <Modal
        open={!!s.restorePw}
        onClose={s.cancelRestorePassword}
        title="백업 암호를 입력하세요"
        description="이 백업 파일은 저장할 때 정한 암호로 잠겨 있습니다."
        footer={
          <ConfirmFooter
            onCancel={s.cancelRestorePassword}
            onConfirm={s.confirmRestorePassword}
            busy={s.busy}
            confirmDisabled={!s.restorePw?.input}
            confirmLabel={s.busy ? '확인하는 중…' : '확인'}
          />
        }
      >
        <form
          className="space-y-2 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            void s.confirmRestorePassword();
          }}
        >
          <p>
            파일: <b>{s.restorePw?.file.name}</b>
          </p>
          <input type="password" className="input w-64" aria-label="백업 암호" autoComplete="off" autoFocus value={s.restorePw?.input ?? ''} onChange={(e) => s.setRestorePwInput(e.target.value)} disabled={s.busy} />
          {s.restorePw?.error ? <p className="text-red-700">{s.restorePw.error}</p> : null}
        </form>
      </Modal>
    </>
  );
}
