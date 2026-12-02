# 청지기 장부 (Steward Ledger) v1.0

**교회 헌금 기록·결산 프로그램**입니다. Windows PC 전용(Electron)이며 헌금 데이터는 이 컴퓨터 안에만 저장되고 밖으로 나가지 않습니다. 앱을 켤 때 구글 로그인에만 인터넷이 필요합니다(PC앱, 로그인 방식·역할은 `docs/plans/권한-체계-계획.md`).

## 문서

| 보고 싶은 것 | 문서 |
| :--- | :--- |
| 무엇을 만드는가 (기능·요구사항) | [PRD.md](PRD.md) |
| 어떻게 만들었는가 (구조·설계 결정) | [ARCHITECTURE.md](ARCHITECTURE.md) |
| 어느 파일을 고치면 되는가 (기능 → 파일 지도) | [docs/CODE_MAP.md](docs/CODE_MAP.md) |
| 사용법 | 앱 안의 **[설명서]** 메뉴 (검색 칸, 잘못 입력했을 때·PC 옮기기·설치가 막힐 때를 다룬 **문제 해결(FAQ)** 포함) |
| 체험해 보기 | [시연 페이지](https://princeps1986-dotcom.github.io/steward-ledger/) (PC 브라우저 권장, 처음 열면 시연 데이터가 자동으로 만들어집니다) |

## 주요 기능

- **빠른 입력:** 키보드만으로 헌금 입력, 같은 헌금 합산, 저장 취소(Ctrl+Z), 현금 계수 대조
- **보고서:** 일별·주별·월별·분기별·연도별, 인쇄(A4 가로), PDF 저장(저장 후 폴더 자동 열기)
- **개인별·대표자별 내역:** 개인 기준 조회, 연도별 보고서에서는 대표자 합산 조회(현재 묶음 / 헌금 당시 묶음 기준)
- **회계 정합성:** 수정·삭제 이력 자동 기록, 납부 당시 묶음 보존, 표기명 옆에 직분 표기
- **백업·복원:** 연도별 백업·복원(다른 PC 백업도 중복 없이 합침), 종료 시·10분마다 자동 백업(10분마다는 마지막 전체 백업 이후 바뀐 연도만)
- **로그인·역할:** 구글 계정으로 로그인하고, 관리·재정담당·열람 역할에 따라 메뉴와 기능이 달라짐. 15분 무조작 시 PIN 잠금, 연도 잠금, 저장 데이터 건별 암호화. 실행 전 구글 OAuth 클라이언트 ID가 필요: git에 올리지 않는 `electron/authConfig.local.cjs`에 `module.exports = { clientId: '…' }` 형태로 적는다(`authConfig.cjs`는 빈 값 템플릿, 설치용 빌드에도 포함. 개발은 환경변수 `STEWARD_GOOGLE_CLIENT_ID`·`STEWARD_GOOGLE_CLIENT_SECRET`)
- **업데이트:** [설정 정보 > 업데이트 확인]을 누를 때만 인터넷에 접속해 바뀐 부분만 받고, 앱을 닫을 때 설치
- **시연 데이터:** 성도 800명 규모의 가상 데이터

## 개발

```bash
npm install
npm run dev        # 개발 서버 http://localhost:5173 (브라우저 모드)
npm run dev:app    # 개발 서버 + Electron 창 (PC앱 모드)
npm test           # 자동 테스트
npm run lint       # 코드 규칙 검사(oxlint: 훅·접근성 등, 경고도 실패)
npm run build      # 타입 검사 + 웹 빌드
```

나머지 명령(타입 검사, 스모크 시험, 설치 파일 빌드 등)은 `package.json`의 `scripts`를 보세요. 시험용 데이터는 `npm run testdata`로 백업 파일을 만든 뒤 [백업 파일 복원]으로 불러옵니다. 폴더 구조, 릴리스 절차, 시연 페이지 배포는 [ARCHITECTURE.md §4](ARCHITECTURE.md#4-코드-구조)와 [§18](ARCHITECTURE.md#18-빌드--실행--배포)을 보세요.
