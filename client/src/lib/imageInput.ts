export const analysisImageContentTypes = ["image/jpeg", "image/png", "image/webp"] as const;
export type AnalysisImageContentType = (typeof analysisImageContentTypes)[number];

const sourceImageExtensions = /\.(?:jpe?g|png|webp|heic|heif|avif)$/i;

export function isSupportedImageSource(file: Pick<File, "name" | "type">) {
  return file.type.startsWith("image/") || sourceImageExtensions.test(file.name);
}

export function normalizedCanvasImage(
  blob: Pick<Blob, "type">,
  dataUrl: string,
): { dataUrl: string; contentType: AnalysisImageContentType } {
  if (!analysisImageContentTypes.includes(blob.type as AnalysisImageContentType)) {
    throw new Error("此瀏覽器無法將圖片轉換為可辨識格式。請改用 JPEG、PNG 或重新拍攝。");
  }
  const contentType = blob.type as AnalysisImageContentType;
  if (!dataUrl.startsWith(`data:${contentType};base64,`)) {
    throw new Error("圖片轉換後的格式不正確。請重新拍攝或選擇另一張圖片。");
  }
  return { dataUrl, contentType };
}
