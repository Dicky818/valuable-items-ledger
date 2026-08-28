// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { compressImage } from "./Ledger";

class SafariImageMock {
  naturalWidth = 1200;
  naturalHeight = 800;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;

  set src(_: string) {
    queueMicrotask(() => this.onload?.());
  }
}

class SafariFileReaderMock {
  result: string | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;

  readAsDataURL() {
    this.result = "data:image/png;base64,UE5H";
    queueMicrotask(() => this.onload?.());
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("iOS image picker normalization", () => {
  it("normalizes Safari PNG canvas output for both photo and receipt handler source files", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new Error("HEIC decoder unavailable")));
    vi.stubGlobal("Image", SafariImageMock);
    vi.stubGlobal("FileReader", SafariFileReaderMock);
    vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:safari-heic"), revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(callback => callback(new Blob(["png"], { type: "image/png" })));

    const photo = new File(["heic"], "IMG_4821.HEIC", { type: "" });
    const receipt = new File(["heif"], "receipt.heif", { type: "application/octet-stream" });
    const [photoResult, receiptResult] = await Promise.all([compressImage(photo), compressImage(receipt)]);

    expect(photoResult).toEqual({ contentType: "image/png", dataUrl: "data:image/png;base64,UE5H" });
    expect(receiptResult).toEqual({ contentType: "image/png", dataUrl: "data:image/png;base64,UE5H" });
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
  });
});
