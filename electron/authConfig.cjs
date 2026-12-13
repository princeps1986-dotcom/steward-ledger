// 로그인 설정. defaultAdmin = 기본 관리자 이메일(승인된 계정이 없을 때 이 사람만 비밀번호를 만들어 관리자가 되고, 다른 관리자가 바꾸거나 지울 수 없음).
// 공개 저장소에 이메일을 올리지 않도록 실제 값은 git에 올리지 않는 electron/authConfig.local.cjs에 같은 모양으로 적습니다(있으면 아래 값을 덮어씀).
// 설치용 빌드에도 함께 들어가므로 비밀이 아닙니다. 개발 실행(npm run dev:app)에서는 환경변수 STEWARD_DEFAULT_ADMIN이 우선합니다.
const config = {
  defaultAdmin: '',
  // 이메일 본인 확인(electron/emailVerify.cjs, 보고서 웹 배포와 상관없음). Cloudflare 값이라 비밀이 아닙니다.
  // verifyUrl: 본인 확인용 Access 앱이 지키는 주소 · accessTeam: https://<팀>.cloudflareaccess.com · verifyAud: 그 앱의 AUD 태그
  verifyUrl: '',
  accessTeam: '',
  verifyAud: '',
  // 가입 승인·계정 삭제 때 고칠 Zero Trust 이메일 목록(API 토큰은 관리자가 [관리]에서 넣음). 비우면 자동으로 고치지 않습니다.
  cfAccountId: '',
  verifyListId: '',
};

try {
  Object.assign(config, require('./authConfig.local.cjs'));
} catch (e) {
  // 파일이 없을 때만 넘어갑니다(그 파일 안에서 다른 모듈을 못 찾은 경우는 오류로 알립니다).
  if (e.code !== 'MODULE_NOT_FOUND' || !String(e.message).split('\n')[0].includes('authConfig.local')) throw e;
}

module.exports = config;
