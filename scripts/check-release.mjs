// 설치 파일을 만들기 전 검사(npm run dist가 먼저 부름). 설치한 앱은 기본 관리자 이메일을 electron/authConfig.cjs에서만 읽으므로,
// 비어 있으면 새 PC에서 누가 처음 관리자가 될지 정해지지 않은 앱이 나갑니다.
import { createRequire } from 'node:module';

const { defaultAdmin } = createRequire(import.meta.url)('../electron/authConfig.cjs');
if (typeof defaultAdmin !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(defaultAdmin.trim())) {
  console.error('출시 중단: electron/authConfig.local.cjs에 defaultAdmin(기본 관리자 이메일)이 없습니다. 값을 넣은 뒤 다시 실행하세요.');
  process.exit(1);
}
