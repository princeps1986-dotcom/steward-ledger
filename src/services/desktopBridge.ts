// Electron preload(contextBridge)가 노출하는 최소 API. 일반 브라우저(개발용)에서는 undefined입니다.
import type { Role } from './auth/roles';

interface AutoBackupStatus {
  ok: boolean;
  at: string;
  file?: string;
  error?: string;
}

/** 자동 백업이 끝난 뒤 저장된 파일 경로(내용은 backupWrite로 이미 main에 보냄) */
export interface AutoBackupPayload {
  file: string;
}

/** close = 종료 때 · periodic = 앱을 쓰는 동안 · manual = 저장 위치를 고름(name 필요) */
export interface BackupSessionSpec {
  kind: 'close' | 'periodic' | 'manual';
  /** manual의 파일 이름(영문·숫자·_- 와 .slbk) */
  name?: string;
  /** manual: 사용자가 정한 암호(10자 이상). 자동 백업은 이 PC의 키로 잠그므로 필요 없음 */
  password?: string;
}

/** 백업 파일 종류: plain(예전 일반 파일) · pc(이 PC의 자동 백업) · password(암호가 필요한 직접 백업). error면 열 수 없음 */
interface BackupFileInfo {
  kind?: 'plain' | 'pc' | 'password';
  error?: string;
}

/** 복원 기록(main이 오류 로그에 남김). 개인정보 없이 파일 이름·연도·건수만 */
interface RestoreLogEntry {
  stage: 'start' | 'done' | 'fail';
  file: string;
  years: string[];
  /** 백업 파일의 그 연도 헌금 건수 */
  count?: number;
  /** 복원 전 현재 데이터의 그 연도 헌금 건수 */
  current?: number;
  addedMembers?: number;
  addedTypes?: number;
  error?: string;
}

export interface SavedFileInfo {
  path: string;
  name: string;
}

interface ReceiptBaseInfo {
  /** 안내용 폴더 경로 */
  label: string;
  onOneDrive: boolean;
}

export interface DesktopApi {
  /** 저장한 파일을 기본 프로그램으로 엽니다. 성공 시 빈 문자열, 실패 시 오류 문구. */
  openFile(path: string): Promise<string>;
  showInFolder(path: string): Promise<boolean>;
  /** 현재 화면을 PDF로 저장합니다(저장 창에서 취소하면 false). 저장되면 onDownloadDone으로도 알립니다. */
  savePdf(name: string): Promise<boolean>;
  /** 기부금영수증 성도별 PDF의 기본 저장 위치(문서 폴더)와 OneDrive 여부(관리자·재정담당만) */
  receiptBaseInfo(): Promise<ReceiptBaseInfo | { error: string }>;
  /** 다른 저장 위치 고르기. 취소하면 null. token을 receiptSavePdfTo의 base로 넘깁니다. */
  receiptPickBase(): Promise<(ReceiptBaseInfo & { token: string }) | null | { error: string }>;
  /** 현재 화면을 base(‘documents’ 또는 token)\top\folder\file 로 저장(덮어쓰지 않음). OneDrive 안이면 거절. */
  receiptSavePdfTo(base: string, top: string, folder: string, file: string): Promise<{ path: string } | { error: string }>;
  /** PDF 저장이 끝나면 저장된 경로를 알려 줍니다. 구독 해제 함수를 반환합니다. */
  onDownloadDone(handler: (info: SavedFileInfo) => void): () => void;
  getAutoBackupStatus(): Promise<AutoBackupStatus | null>;
  ackAutoBackupStatus(): Promise<void>;
  /**
   * 백업을 줄 단위로 main에 보내 gzip 파일로 씁니다: begin(세션 번호, manual에서 사용자가 취소하면 null) → write(여러 번)
   * → end(검증 후 저장된 경로). 내역이 달을 넘어 옮겨져 다시 읽어야 하면 restart, 실패하면 abort. 다른 백업이 시작되면 이전 세션은 취소됩니다.
   * 폴더는 main이 정합니다: close·periodic은 기본 백업 폴더, manual은 저장 대화상자.
   */
  backupBegin(spec: BackupSessionSpec): Promise<number | null>;
  backupWrite(id: number, line: string): Promise<boolean>;
  backupRestart(id: number): Promise<number>;
  backupAbort(id: number): Promise<boolean>;
  backupEnd(id: number): Promise<string>;
  /** 복원할 백업 파일의 체크섬을 main이 확인합니다(암호화한 파일은 풀어서). ''=통과, 문구=실패 사유, null=확인하지 않음(경로를 모르는 파일 등) */
  verifyBackupFile?(file: File | string, password?: string): Promise<string | null>;
  /** 백업 파일이 암호화됐는지·암호가 필요한지(null = 경로를 모르는 파일). 파일 대신 listAutoBackups가 준 표식도 받음 */
  inspectBackupFile(file: File | string): Promise<BackupFileInfo | null>;
  /** 전체 복원용: 보관 중인 종료 전체 백업, 최근 것부터. path는 실제 경로가 아니라 main이 해석하는 표식 */
  listAutoBackups(): Promise<SavedFileInfo[]>;
  /** 암호화한 백업을 main이 풀어 줄 단위 평문 조각으로 건넵니다: open → read(끝이면 null) → close */
  openBackupReader(file: File | string, password?: string): Promise<number>;
  readBackup(id: number): Promise<Uint8Array | null>;
  closeBackupReader(id: number): Promise<boolean>;
  /**
   * 종료 직전 main이 요청하면 handler가 백업을 저장하고 결과를 반환합니다(null = 백업 생략, blocked = 복원 중이라 닫지 않음,
   * unsaved = 저장하지 않은 입력이 있어 main이 닫을지 먼저 물음. 사용자가 버리고 닫기를 고르면 discardUnsaved로 다시 요청).
   */
  onBackupRequest(handler: (opts: { discardUnsaved: boolean }) => Promise<AutoBackupPayload | { blocked: true } | { unsaved: true } | null>): () => void;
  /** 종료 중 자동 백업을 기다리다 사용자가 [백업 없이 종료]를 누른 경우 */
  skipBackup(): void;
  /** 백업 실패 후 사용자가 종료를 취소해 앱을 계속 쓰게 된 경우 main이 알려 줍니다. */
  onBackupCancelled(handler: () => void): () => void;
  /** Windows를 잠그거나 절전에 들어갈 때 main이 알려 줍니다(앱 화면도 잠금). */
  onSystemLock(handler: () => void): () => void;
  /** [업데이트 확인]: 이때만 인터넷에 접속합니다. 실패하면 error에 안내 문구. */
  checkForUpdate(): Promise<UpdateCheck>;
  /** 바뀐 부분만 내려받습니다. ready면 앱을 닫을 때 설치하고 다시 엽니다. */
  downloadUpdate(): Promise<{ ready?: true; error?: string }>;
  /** 보고서 클라우드 연결 상태(관리자·재정담당). 토큰 비밀값은 오지 않습니다. */
  cloudStatus(): Promise<CloudStatus | { error: string }>;
  /** 이메일 본인 확인 목록 자동 관리(관리자): ready=이 앱에 목록 설정이 있음, configured=API 토큰을 넣었음 */
  verifyListStatus(): Promise<{ ready: boolean; configured: boolean } | { error: string }>;
  /** API 토큰 저장(목록을 실제로 읽어 본 뒤). 기본 관리자·승인된 계정 중 목록에 없던 added명을 함께 넣음. 토큰 값은 다시 돌려받을 수 없음 */
  verifyListSaveToken(token: string): Promise<{ ok: true; added: number } | { error: string }>;
  /** 클라우드 연결 정보 저장(관리자). clientSecret을 비우면 저장된 값을 그대로 씁니다. */
  cloudSaveConfig(form: { endpoint: string; clientId: string; clientSecret: string }): Promise<{ ok: true } | { error: string }>;
  /** [연결 확인](관리자): 서비스 토큰을 붙여 열람 웹사이트의 /api/health */
  cloudHealth(): Promise<{ ok: true } | { error: string }>;
  /** 주별·월별 보고서 JSON을 올립니다(관리자·재정담당). main이 이름·크기·모양을 다시 확인합니다. */
  cloudUpload(key: string, body: string): Promise<{ ok: true; key: string } | { error: string }>;
  /** 내려받기 진행률(0~100) */
  onUpdateProgress(handler: (percent: number) => void): () => void;
  /** 복원 기록을 main의 오류 로그에 남깁니다. */
  logRestore?(entry: RestoreLogEntry): void;
  /** 로그인 상태: email=지금 로그인한 계정(없으면 null), isDefaultAdmin=기본 관리자 */
  authStatus(): Promise<AuthStatus>;
  /** 로그인 화면에서 이메일을 넣었을 때의 상태(등록 안 됨·승인 대기·비밀번호 없음·사용 중·사용 중지) */
  authLookup(email: string): Promise<AccountLookup | AuthError>;
  /** [가입하기]: 승인 대기 계정을 만듭니다(관리자가 승인해야 로그인). */
  authSignUp(form: { email: string; password: string }): Promise<{ ok: true } | AuthError>;
  /** 비밀번호가 없는 계정의 비밀번호 만들기(로그인되지는 않음). 본인 확인이 필요한 계정(emailCheck)은 먼저 authVerifyEmail. */
  authCreatePassword(form: { email: string; password: string }): Promise<{ ok: true } | AuthError>;
  /** 이메일 + 비밀번호 로그인(인터넷 필요 없음). 비밀번호는 main이 확인하고 화면에는 계정만 돌려줍니다. */
  authLogin(form: { email: string; password: string }): Promise<{ email: string; role: Role } | AuthError>;
  /** 비밀번호를 잊었을 때 재설정(누구나, authVerifyEmail을 먼저 마쳐야 함) */
  authRecover(form: { email: string; password: string }): Promise<{ ok: true } | AuthError>;
  /** 이메일 본인 확인: Cloudflare 확인 창(일회용 PIN)을 열고, 같은 이메일로 확인되면 5분 동안 비밀번호 만들기·재설정을 한 번 허용합니다. */
  authVerifyEmail(email: string): Promise<{ ok: true } | AuthError>;
  authChangePassword(current: string, next: string): Promise<{ ok: true } | AuthError>;
  /** 잠금 풀기(비밀번호). 계정이 중지·삭제됐으면 main이 로그아웃시킵니다. */
  authUnlockPassword(password: string): Promise<{ ok: true } | AuthError>;
  /** 자동 잠금 해제용 PIN(숫자 6자리)을 만듭니다. 로그인한 계정의 것만 다룹니다. */
  authSetPin(pin: string): Promise<{ ok: true } | { error: string }>;
  /** ok:false의 left=남은 시도 · locked=5회 실패로 로그아웃됨(비밀번호로 다시 로그인) · noPin=PIN이 아직 없음 */
  authVerifyPin(pin: string): Promise<{ ok: true } | { ok: false; left: number } | { ok: false; locked: true } | { ok: false; noPin: true } | { ok: false; disabled: true } | { error: string }>;
  /** 계정·역할 관리(관리자만, main이 확인). 실패하면 { error }. */
  usersList(): Promise<{ users: UserEntry[] } | { error: string }>;
  /** rebuiltAt: 데이터가 있던 PC에서 계정 목록을 새로 만든 시각(관리자가 확인하기 전까지) */
  usersLog(): Promise<{ log: AccountLogEntry[]; rebuiltAt: string | null } | { error: string }>;
  usersAckRebuilt(): Promise<{ ok: true } | { error: string }>;
  /** 가입 신청 승인(역할을 줌) */
  /** warning: 계정은 바꿨지만 이메일 본인 확인 목록(Cloudflare)에 넣거나 빼지 못함 */
  usersApprove(email: string, role: Role): Promise<{ ok: true; warning?: string } | { error: string }>;
  /** 가입 신청이면 거절, 승인된 계정이면 삭제 */
  usersRemove(email: string): Promise<{ ok: true; warning?: string } | { error: string }>;
  /** 비밀번호를 지움(그 사람은 이메일 본인 확인 뒤 새로 만듦) */
  usersResetPassword(email: string): Promise<{ ok: true } | { error: string }>;
  usersSetRole(email: string, role: Role): Promise<{ ok: true } | { error: string }>;
  usersSetDisabled(email: string, disabled: boolean): Promise<{ ok: true } | { error: string }>;
  /** 저장 데이터 열쇠(base64, 로그인 뒤에만). 예전 저장소(IndexedDB)의 건별 암호를 풀어 옮길 때만 씁니다. */
  dataKey(): Promise<{ key: string } | { error: string; code?: string }>;
  /**
   * 장부 저장소(암호화 SQLite)를 엽니다(로그인 뒤). code: DATA_KEY_UNREADABLE(열쇠를 풀 수 없음, Windows 계정이 바뀌었거나 다시 설치됨) ·
   * KEY_MISMATCH(열쇠가 저장소 파일과 맞지 않음). hasData: 저장소 파일이 있는지
   */
  ledgerOpen(): Promise<{ ok: true } | { error: string; code?: string; hasData?: boolean }>;
  /** 저장소 함수 호출(storage/ledgerStore.ts의 이름). 오류면 code에 SQLITE_FULL 같은 원인 */
  ledgerCall(method: string, args: unknown[]): Promise<{ value: unknown } | { error: string; code?: string }>;
  /** 새로 시작(관리자): 열 수 없는 저장소 파일(과 풀 수 없는 열쇠)을 .old로 남기고 빈 저장소를 엽니다. 멀쩡한 저장소는 건드리지 않습니다. */
  ledgerStartOver(): Promise<{ ok: true } | { error: string }>;
  authLogout(): Promise<void>;
}

/** 실패 문구. 비밀번호를 5번 틀려 막혔으면 다시 시도할 수 있을 때까지 남은 초 */
export interface AuthError {
  error: string;
  waitSeconds?: number;
}

/** unknown=등록 안 됨(가입하기) · pending=승인 대기 · noPassword=비밀번호 만들기 · active=비밀번호 입력 · disabled=사용 중지 */
type AccountState = 'unknown' | 'pending' | 'noPassword' | 'active' | 'disabled';
interface AccountLookup {
  state: AccountState;
  isDefaultAdmin: boolean;
  /** noPassword인데 비밀번호를 만들기 전에 이메일 본인 확인(authVerifyEmail)을 해야 함(초기화된 계정, 본인 확인 목록이 있는 PC만 · 계정 목록을 다시 만드는 이 PC의 관리자) */
  emailCheck?: boolean;
  /** active인데 5번 틀려 막혀 있으면 남은 초 */
  waitSeconds?: number;
}

/** 계정 목록의 한 줄(sub·해시는 화면에 주지 않음). pending=가입 신청, hasPassword=false는 "비밀번호 만들기 전" */
export interface UserEntry {
  email: string;
  role: Role;
  addedAt: string;
  disabled: boolean;
  pending: boolean;
  hasPassword: boolean;
  hasPin: boolean;
  isDefaultAdmin: boolean;
}

/** 계정 기록의 구분: 로그인·가입·비밀번호·권한·기타. 예전 기록에는 없습니다(src/services/domain/accountLog.ts가 내용으로 나눔). */
export type AccountLogKind = 'login' | 'signup' | 'password' | 'role' | 'other';

/** 계정 기록의 한 줄(who = 한 사람의 이메일) */
export interface AccountLogEntry {
  at: string;
  who: string;
  text: string;
  kind?: AccountLogKind;
}

interface AuthStatus {
  email: string | null;
  role: Role | null;
  hasPin: boolean;
  /** 기본 관리자(다른 관리자가 내리거나 지울 수 없음) */
  isDefaultAdmin?: boolean;
  /** 화면을 다시 불러와 잠김: PIN·비밀번호로 풀기 전에는 main이 데이터 열쇠를 주지 않음 */
  locked?: boolean;
}

export interface CloudStatus {
  configured: boolean;
  endpoint: string;
  clientId: string;
}

export interface UpdateCheck {
  current: string;
  latest?: string;
  available?: boolean;
  error?: string;
}

declare global {
  interface Window {
    desktop?: DesktopApi;
  }
}

export const desktop = (): DesktopApi | undefined => window.desktop;
