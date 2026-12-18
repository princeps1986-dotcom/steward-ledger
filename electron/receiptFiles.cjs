// 기부금영수증 성도별 PDF 저장 위치 검사(docs/plans/기부금영수증-일괄발급-계획.md 5절).
// Electron 없이 시험할 수 있도록 main.cjs에서 떼어 냈습니다(src/services/receiptFiles.test.ts).
const path = require('node:path');
const fs = require('node:fs/promises');

const TOP = /^(시연용_)?\d{4}_기부금_영수증$/;
// 폴더 이름은 공백도 금지(공백 대신 _), 파일 이름은 기존 PDF 저장과 같은 금지 문자만
const BAD_FOLDER = /[\\/:*?"<>|\u0000-\u001f\s]/;
const BAD_FILE = /[\\/:*?"<>|\u0000-\u001f]/;
/** PDF 저장 이름(보고서·영수증 공통): 경로 구분자·Windows 금지 문자·제어문자가 없고 .pdf로 끝남 */
/** Windows가 장치 이름으로 쓰는 이름(확장자가 붙어도 같음): 폴더로 만들 수 없어 앞에 _를 붙입니다(영문 이름 'Con' 같은 성도). */
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
const PDF_NAME = /^[^\\/:*?"<>|\u0000-\u001f]+\.pdf$/i;

const inside = (parent, child) => {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

/** 기준 폴더가 OneDrive 동기화 폴더 안이면 true: 환경변수가 가리키는 폴더 안이거나 경로 조각이 OneDrive로 시작 */
// Windows 경로 규칙(path.win32)으로 봅니다: 리눅스 CI 시험에서도 D:\... 를 절대 경로로 읽도록.
function isOnOneDrive(dir, env = process.env) {
  const full = path.win32.resolve(dir);
  const lower = full.toLowerCase();
  const roots = [env.OneDrive, env.OneDriveConsumer, env.OneDriveCommercial].filter(Boolean).map((r) => path.win32.resolve(r).toLowerCase());
  if (roots.some((r) => lower === r || lower.startsWith(r.endsWith('\\') ? r : `${r}\\`))) return true;
  return full.split(/[\\/]+/).some((part) => /^onedrive/i.test(part));
}

/** 화면이 넘긴 이름 조각을 검사하고 기준 폴더 아래 전체 경로를 만듭니다. 어기면 오류. */
function receiptFilePath(baseDir, top, folder, file) {
  if (typeof top !== 'string' || !TOP.test(top)) throw new Error('잘못된 폴더 이름');
  if (typeof folder !== 'string' || !folder || folder === '.' || folder === '..' || BAD_FOLDER.test(folder) || folder.endsWith('.')) throw new Error('잘못된 성도 폴더 이름');
  if (typeof file !== 'string' || !PDF_NAME.test(file) || BAD_FILE.test(file)) throw new Error('잘못된 파일 이름');
  const topDir = path.join(baseDir, top);
  const full = path.join(topDir, RESERVED.test(folder) ? `_${folder}` : folder, file);
  if (!inside(topDir, full)) throw new Error('잘못된 저장 위치');
  return full;
}

/** 덮어쓰지 않고 씁니다: 같은 이름이 있으면 이름_2.pdf, 이름_3.pdf … 실제로 쓴 경로를 돌려줍니다. */
async function writeNewFile(filePath, data) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const { dir, name, ext } = path.parse(filePath);
  for (let n = 1; n < 1000; n++) {
    const target = n === 1 ? filePath : path.join(dir, `${name}_${n}${ext}`);
    try {
      await fs.writeFile(target, data, { flag: 'wx' });
      return target;
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
    }
  }
  throw new Error('같은 이름의 파일이 너무 많습니다.');
}

module.exports = { isOnOneDrive, receiptFilePath, writeNewFile, PDF_NAME };
