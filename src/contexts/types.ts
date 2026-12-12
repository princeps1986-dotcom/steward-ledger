// 핵심 데이터 모델 (ARCHITECTURE.md §5)

/** 성도 마스터 데이터 */
export interface Member {
  id: string;
  name: string;
  position: string;
  phoneLast4?: string;
  /** 합산 묶음 ID = 최초 대표자의 Member.id. 대표자가 바뀌어도 유지되고 isFamilyHead만 이전됩니다. */
  familyGroupId?: string;
  isFamilyHead: boolean;
  isActive: boolean;
  /** 등록일 YYYY-MM-DD. 이 필드가 생기기 전 성도는 없을 수 있습니다(registeredDateOf로 표시). */
  registeredAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** 헌금 종류 설정 */
export interface OfferingType {
  id: string;
  name: string;
  displayArea: 'PRIMARY' | 'DROPDOWN';
  quickAmounts: number[];
  sortOrder: number;
  isActive: boolean;
}

/** 헌금 내역 (월별 샤딩: donations_{YYYY-MM}, v1.2) */
export interface Donation {
  id: string;
  date: string; // YYYY-MM-DD
  memberId: string | null;
  donorDisplayName: string;
  familyGroupIdSnapshot?: string | null;
  offeringTypeId: string;
  amount: number;
  memo?: string;
  createdAt: string;
}

/** 건별 수정/삭제 감사 로그 */
export interface DonationAuditLog {
  id: string;
  targetId: string;
  action: 'UPDATE' | 'DELETE';
  beforeSnapshot: Donation;
  afterSnapshot: Donation | null;
  /** 필수. 사용자 입력 또는 시스템 자동 기입(합산·복구하기) */
  reason: string;
  timestamp: string;
  /** 고친 사람(로그인 이메일). 로그인이 없는 브라우저 모드와 이전 이력에는 없습니다. */
  actor?: string;
}

/**
 * 기간 헌금 삭제의 요약 이력: 지운 헌금마다가 아니라 한 번 지울 때 한 줄(여러 해에 걸치면 해마다 한 줄)만 남깁니다.
 * 한 해 이력이 백업 한 줄 한도(64MB)를 넘지 않게 하려는 것입니다. 지운 헌금 하나하나의 내용은 남지 않습니다.
 */
export interface PeriodDeleteLog {
  id: string;
  action: 'PERIOD_DELETE';
  /** 이 해에서 지운 범위(YYYY-MM, 양 끝 포함, 같은 해) */
  from: string;
  to: string;
  count: number;
  amount: number;
  /** 헌금 종류별 건수·금액 */
  byType: { offeringTypeId: string; count: number; amount: number }[];
  reason: string;
  timestamp: string;
  actor?: string;
}

/** 감사 로그 (연도별 샤딩: audit_logs_{YYYY}) */
export type AuditLog = DonationAuditLog | PeriodDeleteLog;

/** 버전 호환 JSON 백업 컨테이너 */
export interface BackupEnvelope {
  appVersion: string;
  schemaVersion: number;
  exportedAt: string;
  checksum: string;
  payload: BackupPayload;
}

export interface BackupPayload {
  members: Member[];
  offeringTypes: OfferingType[];
  donationsByYear: Record<string, Donation[]>;
  auditLogsByYear: Record<string, AuditLog[]>;
}

/** 환경 설정 */
export interface AppSettings {
  recipientEmail: string;
  /** 이 금액을 초과하면 저장 전 확인창 */
  largeAmountThreshold: number;
  autoBackupEnabled: boolean;
  lastBackupAt: string | null;
  /** 마지막으로 정상 성공한 종료 자동 백업 시각(다음 실행 때 반영) */
  lastCloseBackupAt: string | null;
  /** 연도별 마지막 수동 백업([백업 파일 저장]) 시각. 키는 연도('2026') */
  manualBackupAt: Record<string, string>;
  /** 화면 글자 크기 (작게/보통/크게/매우 크게) */
  fontScale: FontScale;
  theme: AppTheme;
  printTheme: PrintTheme;
  /** 변경 내역 창을 마지막으로 확인한 데스크톱 앱 버전(업데이트 후 첫 실행에 한 번 보여 주기용) */
  seenVersion?: string;
  /** 잠긴(마감한) 연도. 잠긴 연도의 헌금은 입력·수정·삭제할 수 없습니다(걸기: 관리자·재정담당, 풀기: 관리자) */
  lockedYears: string[];
  /** 기부금영수증에 찍을 교회 정보(헌금 종류 화면에서 입력). 백업 파일에는 들어가지 않습니다 */
  churchInfo?: ChurchInfo;
  /** 보고서 클라우드 업로드 첫 동의 시각(이 PC). 백업에 들어가지 않아 새 PC에서는 다시 묻습니다 */
  cloudConsentAt?: string;
  /** 올린 보고서의 내용 지문(저장 이름 → reportDigest). "올림"/"올린 뒤 바뀜" 표시용 */
  cloudUploads?: Record<string, string>;
}

/** 기부금영수증의 기부금 단체·수령인 정보 */
export interface ChurchInfo {
  name: string;
  address: string;
  /** 사업자등록번호(고유번호) */
  registrationNo: string;
  /** 기부금공제대상 공익법인등 근거법령 */
  legalBasis: string;
  pastorName: string;
  /** 교회 직인 이미지(PNG data URL) */
  sealImage?: string;
  /** 담임목사 도장 이미지(PNG data URL) */
  pastorSealImage?: string;
}

export type FontScale = 'SMALL' | 'NORMAL' | 'LARGE' | 'XLARGE';
/** 화면 테마: 차분한 블루(기본) / 밝고 따뜻한 / 깔끔한 화이트 / 스프레드시트 초록 / 보라 */
export type AppTheme = 'BLUE' | 'WARM' | 'WHITE' | 'GREEN' | 'PURPLE';
/** 인쇄 양식 색상: 흑백(기본) / 밝고 따뜻한 / 깔끔한 화이트 / 스프레드시트 초록 / 보라 */
export type PrintTheme = 'MONO' | 'WARM' | 'WHITE' | 'GREEN' | 'PURPLE';

export const DEFAULT_SETTINGS: AppSettings = {
  recipientEmail: '',
  largeAmountThreshold: 10_000_000,
  autoBackupEnabled: true,
  lastBackupAt: null,
  lastCloseBackupAt: null,
  manualBackupAt: {},
  fontScale: 'NORMAL',
  theme: 'BLUE',
  printTheme: 'MONO',
  lockedYears: [],
};

/** 헌금 저장 입력 (한 봉투의 한 종류) */
export interface DonationDraft {
  date: string;
  memberId: string | null;
  donorDisplayName: string;
  familyGroupIdSnapshot: string | null;
  offeringTypeId: string;
  amount: number;
  memo?: string;
}

/** 한 번의 저장 묶음 (입력 이력 패널·복구하기 단위, 메모리 전용) */
export interface SaveBatch {
  batchId: string;
  savedAt: string;
  date: string;
  donorDisplayName: string;
  createdIds: string[];
  /** 저장 직후의 새 내역(createdIds와 같은 순서). 복구하기 전에 그 뒤로 수정됐는지 확인하는 데 씁니다. */
  createdAfter: Donation[];
  mergedBefore: Donation[];
  /** 합산 직후의 내역(mergedBefore와 같은 id). 복구하기 전에 그 뒤로 수정됐는지 확인하는 데 씁니다. */
  mergedAfter: Donation[];
  lines: { offeringTypeId: string; amount: number; merged: boolean }[];
}

export type DuplicateResolution = 'MERGE' | 'SEPARATE';

export const APP_VERSION = '1.6.2';
export const SCHEMA_VERSION = 2;
