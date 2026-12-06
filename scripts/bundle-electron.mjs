// 설치 파일용 main·preload 묶기(npm run dist가 부름). 개발 실행·시험은 electron/ 원본을 그대로 씁니다.
// electron/*.cjs를 main.cjs·preload.cjs 두 파일로 묶고 압축해 dist-electron/에 둡니다(설치 파일에는 이 두 파일만 들어가 원래 파일 이름·주석이 남지 않음).
// 소스맵(묶은 위치 → 원래 파일·줄)은 설치 파일에 넣지 않고 release/sourcemaps/<버전>/에 따로 둡니다. 오류 로그의 위치를 원래 줄로 찾을 때 씁니다.
// 소스맵에는 원본 코드가 함께 들어 있으므로(authConfig.local.cjs 포함) git이나 남에게 넘기지 않습니다(release/는 .gitignore).
import { build } from 'vite';
import { builtinModules } from 'node:module';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const OUT = 'dist-electron';
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
// electron·Node 내장 모듈·dependencies(electron-log 등)는 묶지 않고 그대로 require합니다(설치 파일의 node_modules에 들어감).
const bare = new Set(['electron', ...builtinModules, ...Object.keys(pkg.dependencies ?? {})]);
const external = (id) => id.startsWith('node:') || bare.has(id.split('/').slice(0, id.startsWith('@') ? 2 : 1).join('/'));

rmSync(OUT, { recursive: true, force: true });
// preload는 sandbox라 다른 파일을 require할 수 없으므로 main과 따로 묶어 늘 한 파일이 되게 합니다.
for (const name of ['main', 'preload']) {
  await build({
    configFile: false,
    logLevel: 'warn',
    publicDir: false,
    build: {
      ssr: true,
      outDir: OUT,
      emptyOutDir: false,
      minify: true,
      sourcemap: 'hidden', // .map 파일만 만들고 묶은 파일에는 위치를 적지 않음
      rolldownOptions: {
        input: { [name]: `electron/${name}.cjs` },
        external,
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  });
}

const maps = join('release', 'sourcemaps', pkg.version);
mkdirSync(maps, { recursive: true });
for (const f of readdirSync(OUT)) if (f.endsWith('.map')) renameSync(join(OUT, f), join(maps, f));
const left = readdirSync(OUT).sort().join(',');
if (left !== 'main.cjs,preload.cjs') {
  console.error(`묶기 실패: ${OUT}에 main.cjs·preload.cjs만 있어야 하는데 [${left}]입니다.`);
  process.exit(1);
}
console.log(`묶음: ${OUT}/main.cjs·preload.cjs, 소스맵: ${maps}`);
