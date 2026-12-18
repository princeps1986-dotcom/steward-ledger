import { afterAll } from 'vitest';
// 시험 파일마다 새 메모리 SQLite로 저장소를 띄웁니다(PC앱과 같은 SQL, IPC만 빠짐).
import './services/storage/testLedger';

// 시험 파일이 끝나면 화면 환경(jsdom)이 바로 사라집니다. 그때까지 남은 저장소 읽기가 화면에 값을 넣으려다 오류를 내므로,
// 남은 읽기가 끝나도록 차례를 넘깁니다(시간이 아니라 횟수로 기다려 느린 PC에서도 같음).
afterAll(async () => {
  if (typeof window === 'undefined') return;
  for (let i = 0; i < 300; i++) await new Promise((ok) => setImmediate(ok));
});
