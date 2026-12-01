/** 도장 이미지: 긴 변을 이 크기 이하로 줄여 저장합니다(인쇄 22mm에 충분하고 설정을 작게 유지). */
const MAX_SIDE = 400;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_DATA_URL_CHARS = 300 * 1024;

/** 고르기 전에 걸러 낼 파일이면 그 이유, 괜찮으면 null */
export function sealFileError(file: { type: string; size: number }): string | null {
  if (file.type !== 'image/png' && file.type !== 'image/jpeg') return 'PNG 또는 JPG 이미지만 등록할 수 있습니다.';
  if (file.size > MAX_FILE_BYTES) return '5MB 이하의 이미지만 등록할 수 있습니다.';
  return null;
}

/** 이미지를 줄여 PNG data URL로 돌려줍니다(투명 배경 유지). 실패하면 한글 문장의 Error */
export async function readSealImage(file: File): Promise<string> {
  const err = sealFileError(file);
  if (err) throw new Error(err);
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file);
  } catch {
    throw new Error('이미지를 읽지 못했습니다. 다른 파일을 골라 주세요.');
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bmp.width * scale));
  canvas.height = Math.max(1, Math.round(bmp.height * scale));
  canvas.getContext('2d')?.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  const url = canvas.toDataURL('image/png');
  if (url.length > MAX_DATA_URL_CHARS) throw new Error('이미지가 너무 복잡해 저장할 수 없습니다. 배경이 투명한 단순한 도장 이미지를 써 주세요.');
  return url;
}
