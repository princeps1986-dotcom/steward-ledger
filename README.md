# 청지기 장부 (Steward Ledger)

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
- **기부금영수증:** 보고서 > 개인별에서 연도·성도를 골라 헌금 종류별 내역이 든 영수증을 인쇄·PDF 저장(교회 정보·직인은 [헌금 종류] 화면 맨 아래에서 입력, 잠그지 않은 연도는 경고를 보여 줌)
- **불러오기:** 성도 명단과 헌금 내역을 CSV 파일이나 표 계산 프로그램에서 복사한 표로 한꺼번에 등록(양식 다운로드 제공)
- **회계 정합성:** 수정·삭제 이력 자동 기록, 납부 당시 묶음 보존, 표기명 옆에 직분 표기
- **백업·복원:** 백업 파일은 암호화(`.slbk`)하고 체크섬으로 검증합니다. 직접 백업은 10자 이상 암호를 걸어 다른 PC로 옮길 수 있고, 연도별 백업·복원(다른 PC 백업도 중복 없이 합침)을 지원합니다. 종료 시·10분마다 자동 백업(10분마다는 마지막 전체 백업 이후 바뀐 연도만, 종료 백업은 최근 10개와 지난 6개월은 달마다 1개 보관)은 이 PC의 키로 잠깁니다. 복원할 때는 확인한 파일을 실제 복원 단계에서 다시 검사하고, 잠근 연도는 바꾸지 않습니다.
- **로그인·역할:** 구글 계정으로 로그인하고, 관리·재정담당·열람 역할에 따라 메뉴와 기능이 달라짐. 15분 무조작 시 PIN 잠금, 연도 잠금, 저장 데이터 건별 암호화. 계정 목록(`users.bin`)과 데이터 열쇠(`data-key.bin`)는 Windows 보안 저장소(DPAPI)로 잠기며, 계정 목록이 지워지면 이 PC의 관리자만 다시 관리자가 됩니다(`docs/plans/계정목록-보호-계획.md`). 실행 전 구글 OAuth 클라이언트 ID가 필요: git에 올리지 않는 `electron/authConfig.local.cjs`에 `module.exports = { clientId: '…' }` 형태로 적는다(`authConfig.cjs`는 빈 값 템플릿, 설치용 빌드에도 포함. 개발은 환경변수 `STEWARD_GOOGLE_CLIENT_ID`·`STEWARD_GOOGLE_CLIENT_SECRET`)
- **업데이트:** [설정 정보 > 업데이트 확인]을 누를 때만 인터넷에 접속해 바뀐 부분만 받고, 앱을 닫을 때 설치하고 자동으로 다시 엶
- **시연 데이터:** 성도 800명 규모의 가상 데이터

## 개발

```bash
npm install
npm run dev        # 개발 서버 http://localhost:5173 (브라우저 모드)
npm run dev:app    # 개발 서버 + Electron 창 (PC앱 모드)
npm test           # 자동 테스트
npm run lint       # 코드 규칙 검사(oxlint: 훅·접근성 등, 경고도 실패)
npm run build      # 타입 검사 + 웹 빌드
npm run smoke      # 빌드한 앱을 임시 데이터 폴더로 띄워 시작·보안 설정·IPC·백업 확인 (build 후)
npm run dist       # 설치 파일(release/) — 클라이언트 ID 확인·lint·test·build를 거침
```

- `npm install` 뒤 Electron 실행 파일이 받아지지 않았으면(`node_modules/electron/dist`가 없음) `node node_modules/electron/install.js`를 한 번 실행하세요.
- 설치용으로 묶은 앱은 `npx electron-builder --win dir --publish never` 뒤 `SMOKE_EXE=release\win-unpacked\StewardLedger.exe npm run smoke`로, 원격 디버깅 옵션을 거절하는지 확인합니다.

나머지 명령은 `package.json`의 `scripts`를 보세요. 시험용 데이터는 `npm run testdata`로 백업 파일을 만든 뒤 [백업 파일 복원]으로 불러옵니다. 폴더 구조, 릴리스 절차, 시연 페이지 배포는 [ARCHITECTURE.md §4](ARCHITECTURE.md#4-코드-구조)와 [§18](ARCHITECTURE.md#18-빌드--실행--배포)을 보세요.
