import { describe, expect, it } from "vitest";
import { isSupportedImageSource, normalizedCanvasImage } from "./imageInput";

describe("image input normalization", () => {
  it("accepts iOS HEIC files even when Safari omits the MIME type", () => {
    expect(isSupportedImageSource({ name: "IMG_4821.HEIC", type: "" })).toBe(true);
    expect(isSupportedImageSource({ name: "receipt.heif", type: "application/octet-stream" })).toBe(true);
    expect(isSupportedImageSource({ name: "notes.pdf", type: "application/pdf" })).toBe(false);
  });

  it("uses the canvas output MIME instead of assuming WebP", () => {
    expect(normalizedCanvasImage({ type: "image/png" }, "data:image/png;base64,AA==")).toEqual({
      contentType: "image/png",
      dataUrl: "data:image/png;base64,AA==",
    });
  });

  it("rejects an unsupported or mismatched normalized output safely", () => {
    expect(() => normalizedCanvasImage({ type: "image/gif" }, "data:image/gif;base64,AA==")).toThrow("無法將圖片轉換");
    expect(() => normalizedCanvasImage({ type: "image/jpeg" }, "data:image/png;base64,AA==")).toThrow("格式不正確");
  });
});
