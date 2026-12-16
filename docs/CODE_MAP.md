# 청지기 장부 — 코드 지도 (기능 → 파일)

기능을 고칠 때 **어느 파일부터 보면 되는지**를 한곳에 모았습니다. 그래프(`graphify query`)가 기능 이름에서 파일을 바로 찾도록, 기능마다 제목 아래에 실제 경로를 적었습니다. 설계 이유는 [ARCHITECTURE.md](../ARCHITECTURE.md), 요구사항은 [PRD.md](../PRD.md)를 보세요. 파일을 옮기거나 이름을 바꾸면 이 문서도 함께 고칩니다.

계층은 화면(`components`) → 화면 로직(`hooks`) → 상태(`contexts`) → 순수 규칙(`services/domain`) · 저장(`services/storage`) 순으로 아래를 호출합니다. 데스크톱 전용 기능은 `src/services/desktopBridge.ts`를 거쳐 `electron/`으로 갑니다.

## 헌금 입력
- 화면: `src/components/pages/donation-input/DonationInputPage.tsx` (성도 찾기 `MemberSearchBox.tsx`, 금액 `AmountRow.tsx`, 합계 대조 `DailyTotalsBar.tsx`, 최근 입력 `HistoryPanel.tsx`, 중복 확인 `DuplicateModal.tsx`, 큰 금액 확인 `LargeAmountModal.tsx`, 빠른 등록 `QuickRegisterModal.tsx`, 처음 안내 `FirstRunGuide.tsx`)
- 로직: `src/hooks/useDonationInput.ts`, `useDailyTotals.ts`, `useHistoryItems.ts`, `useDatePicker.ts`
- 규칙: `src/services/domain/amount.ts`(금액), `search.ts`(찾기), `anonymous.ts`(무명·방문자), `donationOps.ts`(같은 헌금 합산·복구하기), `offeringDefaults.ts`
- 저장: `src/contexts/DonationContext.tsx` → `src/services/storage/storageService.ts`(정답 장부와 비교하는 무작위 시험 `src/contexts/donationLedger.test.tsx`)

## 보고서(일별·주별·월별·분기별·연도별·개인별)
- 화면: `src/components/pages/reports/ReportsPage.tsx`, 탭 `SummaryTab.tsx`·`ListTab.tsx`·`PersonalTab.tsx`·`AuditTab.tsx`, 수정 `DonationEditModal.tsx`, 인쇄 머리글 `PrintHeader.tsx`
- 로직(탭마다 한 파일, 모두 `src/hooks/`): `useReportFilters.ts`(기간 선택·250ms 지연, 분기·연도 달별 합계, 공통 `useDebouncedValue`·`useMonthVersionKey`), 종합 `useSummaryReport.ts`(분기·연도 표·주별/월별 표(화면·클라우드 저장이 함께 쓰는 `weeklyMatrixOf`)·헌금 종류 표시·인쇄 가능 여부), 전체 내역 `useDonationListReport.ts`, 개인별 `usePersonalReport.ts`, 이력 `useAuditLogTab.ts`, 인쇄·PDF `useReportExport.ts`, `useDonationEditor.ts`, `usePaging.ts`, `useIsPrinting.ts`, `useNameTag.ts`
- 규칙: `src/services/domain/periodSummary.ts`(집계), `weekly.ts`, `donationList.ts`, `listPager.ts`, `auditFilter.ts`(수정·삭제 이력), `family.ts`(대표자 합산), `memberName.ts`(동명이인 표기), `positions.ts`(직분), `monthCache.ts`(월 캐시), `compare.ts`
- PDF 저장: `useReportExport.ts`(보고서)·`ReceiptModal.tsx`(영수증) → `desktopBridge.savePdf` → `electron/main.cjs`의 `report:save-pdf`. 넓은 표를 종이 폭에 맞추기: `src/services/printFit.ts`(`main.tsx`에서 설치, 표를 감싼 상자에 `print-fit`)
- 기부금영수증(개인별·대표자별 탭, 연도별): 발급 창 `ReceiptModal.tsx`, 서식 인쇄 화면 `ReceiptSheet.tsx`(body에 그리고 열려 있는 동안만 A4 세로 인쇄 규칙을 넣음, 모양은 `index.css`의 `.receipt-sheet`), 계산·막는 사유·서식 문구 `src/services/domain/receipt.ts`, 시험 `receipt.test.ts`·`ReceiptModal.test.tsx`(PDF 저장 뒤 창 닫힘). 일괄 발급(개인 기준·대표자 합산, 계획 `docs/plans/기부금영수증-일괄발급-계획.md`): 창 `BulkReceiptModal.tsx`(시험 `BulkReceiptModal.test.tsx`)·동작 `src/hooks/useBulkReceipt.ts`, 두 발급 창의 공통 경고·교회 정보 확인창 `ReceiptCommon.tsx`, 목록 구별 표시 `bulkReceiptTag`, 인쇄 모양 스모크 `scripts/smoke.mjs`, 대상·저장 이름 `receipt.ts`의 `bulkReceiptTargets`·`bulkReceiptPaths`·`bulkReceiptTopFolder`, 저장 IPC `electron/main.cjs`의 `receipt:*` → 검사 `electron/receiptFiles.cjs`(시험 `src/services/receiptFiles.test.ts`). 발급 권한 `roles.ts`의 `receipt:issue`
- 클라우드에 저장(종합 보고서, 주별·월별, PC앱 관리·재정담당): 단추·확인 창 `src/components/pages/reports/CloudUploadButton.tsx`, 상태·올리기 `src/hooks/useCloudUpload.ts`, 올릴 JSON·키·지문 `src/services/domain/cloudReport.ts`, 메인 업로드·설정 보관(DPAPI) `electron/cloudUpload.cjs`(`cloud:*` IPC는 `electron/main.cjs`), 연결 설정 화면 `src/components/pages/admin/CloudSection.tsx`·`src/hooks/useCloudSettings.ts`. 열람 웹사이트는 별도 저장소 report-viewer, 계획 `docs/plans/보고서-클라우드-계획.md`
- 일별 헌금 내역 불러오기(일별 보고서, [PDF 저장] 오른쪽): 화면 `DonationImportModal.tsx`(ReportsPage에서 엶, 바깥 틀·파일 선택·붙여넣기 칸은 `src/components/shared/ImportModal.tsx`), 로직 `src/hooks/useDonationImport.ts`, 줄 읽기·붙여넣은 표 변환(`parsePastedDonations`)·성도/종류 매칭·상태 판정(순수 함수) `src/services/import/donationImportService.ts`, 시험 `donationImportService.test.ts`, 화면 시험 `DonationImportModal.test.tsx`

## 성도 정보
- 화면: `src/components/pages/members/MembersPage.tsx`, `MemberEditModal.tsx`, 성도 명단 불러오기 `MemberImportModal.tsx`(바깥 틀·파일 선택·붙여넣기 칸은 헌금 불러오기와 함께 쓰는 `src/components/shared/ImportModal.tsx`)
- 로직: `src/hooks/useMembersPage.ts`, `useMemberForm.ts`, `useMemberImport.ts`(미리보기 행 수정·제외)
- 규칙·상태: `src/services/domain/memberRules.ts`(이름 비교 `compact`·`cleanText`, 묶음의 대표자 `currentHeadOf` — 무작위 시험 `familyRules.test.ts`), `memberSort.ts`, `src/contexts/MemberContext.tsx`, CSV·붙여넣은 이름 열(`parsePastedTable`) `src/services/import/memberImportService.ts`

## 헌금 종류
- `src/components/pages/offerings/OfferingsPage.tsx`, `src/hooks/useOfferingsPage.ts`, `src/contexts/OfferingTypeContext.tsx`
- 기부금영수증 교회 정보·도장 이미지: `ChurchInfoSection.tsx`, `src/hooks/useChurchInfoForm.ts`, 이미지 줄이기 `src/services/domain/sealImage.ts`, 저장은 `AppSettings.churchInfo`(`SettingsContext.tsx`에서 `catalog:edit` 검사)

## 설정 정보(백업·복원·시연 데이터·초기화·업데이트)
- 화면·로직: `src/components/pages/settings/SettingsPage.tsx`, `src/hooks/useSettingsPage.ts`, `src/contexts/SettingsContext.tsx`
- 백업 파일 복원 화면(파일 검사·암호 입력·방법 선택·확인 창·실행): `src/hooks/useRestore.ts`(상태와 동작), `settings/RestoreControls.tsx`(단추와 창), 시험은 `useSettingsPage.test.tsx`. 복원·초기화·시연 뒤 성도·헌금 종류·내역을 모두 다시 읽기는 `src/hooks/useReloadAllData.ts`
- 백업·복원: `src/services/backup/backupService.ts`(줄 단위 백업), `streamRestore.ts`(줄 단위 복원: 연도별 복원과 전체 복원 `full`, 복원 창의 연도 목록 `yearRowsOf`는 이력만 있는 해도 포함, 예전 한 덩어리 JSON은 `payloadBackup`으로 감싸 같은 길로), `mergeRules.ts`(다른 PC 백업 병합), `validation.ts`(체크섬·버전 변환), `sha256.ts`, `autoBackupService.ts`(종료·10분 자동 백업), `backupBusy.ts`(동시 실행 방지)
- 시연 데이터(브라우저 전용, PC앱은 생성 거절, 남은 것은 [전체 초기화]로 지움): `src/services/demo/demoService.ts`, `demoData.ts`, `demoState.ts`, `src/hooks/useAutoDemo.ts`, 화면 `src/components/pages/settings/DemoResetSection.tsx`
- 업데이트 안내: `src/hooks/useNewVersion.ts`(웹), main의 `update:check`(데스크톱)
- 업데이트 후 변경 내역: `src/changelog.ts`(버전별 바뀐 점, 출시 때 package.json 버전과 같은 키로 추가, 주요 항목은 앞에 ★), `src/components/shared/WhatsNewModal.tsx`(첫 실행 때 한 번, 본 버전은 설정 `seenVersion`. 건너뛴 버전 항목까지 모아 ★ 항목은 맨 위 "주요 변경" 상자에)

## 저장소(IndexedDB)
- `src/services/storage/db.ts`(Dexie 정의), `storageService.ts`(원자적 트랜잭션·월 키), `keys.ts`, `storageErrors.ts`, `tabSyncChannel.ts`(창 간 동기화)
- 건별 암호화(권한 체계 4단계): `src/services/storage/cipher.ts`(AES-GCM·열쇠 보관), `storageService.ts`의 `sealDonations`·`openDonations`·`sealAudits`·`openAudits`·`sealMembers`(저장·읽기 때 잠그고 풂, 트랜잭션 안은 `Dexie.waitFor`), `encryptAllPlaintext`(첫 암호화 이전·이어하기), `storageHasRows`·`wipeAllStorage`(열쇠를 잃었을 때), `dataKeyOpensStorage`(받은 열쇠가 저장된 데이터와 맞는지, 열쇠 파일을 잃어 새 열쇠가 온 경우를 막음). 로그인 직후 준비는 `src/services/auth/prepareData.ts`(열쇠 받기 → 백업 → 암호화 이전), 이력의 고친 사람은 `src/services/auth/currentUser.ts`
- 상태 보관: `src/contexts/DonationContext.tsx`(달 단위 메모리 모델)(메모리의 달을 다시 읽지 않는 달 읽기 `useMonthReader`: 일괄 영수증·대표자 합산·분기/연도 합계가 씀), `AppProviders.tsx`, 데이터 모델 `types.ts`

## 데스크톱 셸(Electron)
- `electron/main.cjs`(창, PDF·업데이트·계정 IPC, CSP, 권한·개발자 도구 차단), `electron/backupIpc.cjs`(백업·복원 IPC, 종료 시 자동 백업 `runAutoBackup`), `preload.cjs`(노출 API, 오른쪽 버튼 차단·영구 저장소 요청, 타입은 `src/services/desktopBridge.ts`의 `DesktopApi`)
- `electron/backupCrypto.cjs`(백업 암호화), `backupVerify.cjs`(백업 검증), `backupReader.cjs`(풀린 백업 읽기, 관리자만, 시험 `src/services/backupReader.test.ts`), `restoreLog.cjs`(복원 기록), `dataPaths.cjs`(데이터·백업 폴더), `pcKey.cjs`(자동 백업용 PC 키)
- 로그인(1.5.0 이메일·비밀번호, 계획 `docs/plans/자체-로그인-계획.md`, 권한 체계 `docs/plans/권한-체계-계획.md`): `electron/auth.cjs`(세션: 로그인한 계정·잠김 여부만), `authConfig.cjs`(기본 관리자 `defaultAdmin` 빈 템플릿, 실제 값은 gitignore된 `authConfig.local.cjs`가 덮어씀, 시험 `authConfig.test.ts`), `dataKey.cjs`(데이터 열쇠 DPAPI 저장소와 계정 목록 앵커 `getAnchor`·`setAnchor`(관리자, 예전 복구 코드 해시), IPC `data:key`·`data:key-replace`), `userStore.cjs`(계정·역할 목록 `users.bin`(DPAPI로 잠금, 예전 평문 `users.json`은 옮긴 뒤 지움)·비밀번호·PIN 해시·가입 신청·기록 2,000건, `lookup`·`signUp`·`createPassword`·`login`·`recover`·`passwordProblem`, 계획 `docs/plans/계정목록-보호-계획.md`), 역할 표 `src/services/auth/roles.ts`(`can(role, action)`), 비밀번호 규칙 `src/services/auth/password.ts`, IPC `auth:status|lookup|sign-up|create-password|login|recover|change-password|unlock-password|logout|set-pin|verify-pin`(`desktopBridge.ts`의 `authStatus`·`authLookup`·`authSignUp`·`authCreatePassword`·`authLogin`·`authRecover`·`authChangePassword`·`authUnlockPassword`·`authLogout`·`authSetPin`·`authVerifyPin`), 게이트 `src/components/auth/AuthGate.tsx`(`src/main.tsx`에서 `AppProviders`를 감쌈, 브라우저 모드는 통과)·`src/hooks/useAuthGate.ts`, 로그인·가입·비밀번호 만들기·재설정(이메일 본인 확인) 화면 `src/components/auth/LoginScreen.tsx`, 공통 틀 `AuthCard.tsx`·`PasswordField.tsx`(보기·Caps Lock)·`PasswordRules.tsx`(규칙 체크리스트), 비밀번호 바꾸기 `ChangePasswordModal.tsx`(머리글 `SessionBar.tsx`), 시험 `src/services/auth.test.ts`·`userStore.test.ts`·`auth/password.test.ts`·`auth/roles.test.ts`·`AuthGate.test.tsx`
- 역할 적용(권한 체계 5단계): 판단 `src/services/auth/access.ts`(`allowed`·`assertAllowed`, 브라우저 모드는 관리자와 같음), 메뉴·직접 이동 차단 `src/hooks/useAppShell.ts`(`visiblePages`·`pageAllowed`·`useAppNav`, 관리·계정 기록은 PC앱 관리자만), 보고서 탭 `ReportsPage.tsx`, 설정 화면 `SettingsPage.tsx`, 쓰기 길목 `storageService.ts`의 `transact`, 복원·초기화·시연은 `backupService.ts`·`streamRestore.ts`·`demoService.ts` 진입 함수, main 계정 관리 IPC `users:*`(관리자만)·업데이트·직접 백업은 관리자·재정담당만(`electron/main.cjs`), 시험 `auth/access.test.ts`·`useAppNav.test.tsx`·`rolesScreens.test.tsx`
- 연타 방지·저장 안 한 입력 지키기: `src/hooks/exclusive.ts`(`createExclusive`·`useExclusive`, 확인창 [확인]은 `ConfirmFooter.tsx`), `src/hooks/unsavedChanges.ts`(`useUnsavedChanges`, 메뉴 이동 확인은 `useAppShell.ts`의 `useAppNav`·`App.tsx`), 전각 숫자·만천억 단위 `src/services/domain/amount.ts`(`onlyDigits`·`koreanUnitAmount`), 이름의 보이지 않는 글자 `src/services/domain/memberRules.ts`(`cleanText`)
- 관리자 탭·계정 기록·자동 잠금(권한 체계 6단계): 관리자 탭 `src/components/pages/admin/AdminPage.tsx`·`src/hooks/useAdminPage.ts`(가입 신청 승인·거절, 역할 변경·사용 중지·비밀번호 초기화(그 사람은 로그인 화면 `LoginScreen.tsx`의 [이메일로 본인 확인] 뒤 새로 만듦. 확인 창·IPC `auth:verify-email`은 `electron/main.cjs`의 `openVerifyWindow`, Access 로그인 표 검증과 확인 목록 넣기·빼기는 `electron/emailVerify.cjs`(`verifyAccessJwt`·`createVerifyList`·본인 확인 기록 `createVerifiedEmails`, 설정 `electron/authConfig.cjs`, 시험 `emailVerify.test.ts`), 토큰 입력 `src/components/pages/admin/VerifyListSection.tsx`(IPC `verify-list:status|save-token`))·삭제, 계정 목록을 새로 만든 경고 `rebuiltAt`·`ackRebuilt`, IPC `users:list|approve|remove|reset-password|set-role|set-disabled|ack-rebuilt`), [계정 기록] 메뉴 `src/components/pages/accountLog/AccountLogPage.tsx`(100건씩, 구분 칩·검색, `usersLog`)·구분 나누기·거르기 `src/services/domain/accountLog.ts`(`kindOf`·`filterAccountLog`), 기록은 `electron/userStore.cjs`(`users.bin`의 `log`, 최근 2,000건), 15분 자동 잠금 `src/hooks/useIdleLock.ts`(Windows 잠금·절전은 main `powerMonitor` → `onSystemLock` → `useLock`)·잠금 화면 `AuthGate.tsx`의 `LockScreen`(PIN 또는 비밀번호)·`useAuthGate.ts`의 `lock`·`logout`(열쇠·사용자 버림), 머리글의 로그인 표시·PIN·비밀번호 바꾸기·잠금·로그아웃 `SessionBar.tsx`(`src/hooks/useSession.ts` 컨텍스트), 수정·삭제 이력 탭의 작업자 열 `AuditTab.tsx`, 시험 `lock.test.tsx`·`AdminPage.test.tsx`·`AccountLogPage.test.tsx`·`useIdleLock.test.tsx`
- 점검 반영(권한 체계): main의 로그인·역할 검사 `electron/guards.cjs`(`createGuards`: `freshSession`·`withSession`·`roleIs`·`adminOnly`, `createReloadGuard`: 화면을 다시 불러오면 `auth.lock`으로 잠금, 잠긴 동안 `withSession(fn, { whileLocked })`만 통과), 잠금·PIN·비밀번호 풀기·비밀번호 바꾸기 훅 `src/hooks/useLock.ts`(로그인·준비·로그아웃은 `useAuthGate.ts`), 설정 화면 분리 `useAppUpdate.ts`·`useDemoAndReset.ts`(상태)와 `settings/AppUpdateSection.tsx`·`DemoResetSection.tsx`(화면), 시험 `guards.test.ts`
- 연도 잠금·기간 삭제(권한 체계 7단계): 잠금 값 `AppSettings.lockedYears`(`contexts/types.ts`), 막는 곳 `storageService.ts`의 `transact`(기본 적용, 복원·초기화·시연만 `ignoreYearLocks`), 잠금 권한 확인 `SettingsContext.tsx`의 `update`, 기간 삭제 `DonationContext.tsx`의 `deletePeriod`(요약 이력 `donationOps.ts`의 `makePeriodDeleteLog`, 이력 탭 표시 `useAuditLogTab.ts`·`auditFilter.ts`, `dates.ts`의 `monthsBetween`, `storageService.ts`의 `countDonationsBetween`), 화면 `settings/YearLockSection.tsx`(설정 정보, PC앱에서만 표시)·`settings/PeriodDeleteSection.tsx`(관리자 탭 `admin/AdminPage.tsx`에서 표시), 시험 `contexts/yearLock.test.tsx`
- 브라우저와 PC앱의 기능 차이는 `desktop()`(`desktopBridge.ts`)이 있는지로 갈립니다(`BrowserNotice.tsx`, `useAutoDemo.ts` 등).

## 앱 뼈대·공통 화면
- 시작: `src/main.tsx` → `src/App.tsx`, `src/hooks/useAppShell.ts`(메뉴·종료 백업 처리)
- 공통 부품: `src/components/shared/` (`Modal.tsx`, `DatePicker.tsx`, `Notice.tsx`, `ErrorBoundary.tsx`, `ClosingOverlay.tsx`, `RestoringOverlay.tsx` 등), 테마 `src/services/theme.ts`
- 설명서: `src/components/pages/help/helpContent.ts`(기능이 바뀌면 함께 고침), `HelpPage.tsx`, `src/hooks/useHelpPage.ts`.

## 개발 도구
- 실행: `npm run dev`(브라우저 모드), `npm run dev:app`(`scripts/dev-app.mjs`, 개발 서버 + Electron 창)
- 시험 데이터: `scripts/generate-test-data.mjs`, `testdata-core.mjs` · 스모크 시험: `scripts/smoke.mjs`
- 로고·아이콘: 원본 `build/icon.svg`(머리글 `App.tsx`에서 가져옴, 탭 아이콘은 복사본 `public/favicon.svg`), 설치 파일 아이콘 `build/icon.ico`·`icon.png`는 `npx electron scripts/make-icon.cjs`로 다시 만듦(원본을 바꾸면 favicon도 함께 복사)
- 배포: `.github/workflows/pages.yml`(시연 페이지), `npm run dist`(설치 파일, 먼저 `scripts/check-release.mjs`가 기본 관리자 이메일 `defaultAdmin`이 비었으면 멈춤. `scripts/bundle-electron.mjs`가 main·preload를 `dist-electron/`에 묶고 소스맵은 `release/sourcemaps/<버전>/`에 따로 둠)
