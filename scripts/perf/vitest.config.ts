// `npm run perf` 전용 설정. 일반 시험(vite.config.ts의 test.include: src/**)과 따로 돌립니다.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { environment: 'node', include: ['scripts/perf/perf.test.ts'], testTimeout: 60 * 60 * 1000 },
});
