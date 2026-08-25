import { describe, expect, it } from "vitest";
import { preparePhotoAutofill } from "./photoAutofillFlow";

const photo = { dataUrl: "data:image/webp;base64,AAAAAAAAAAAAAAAAAAAAAAAA", contentType: "image/webp" as const };
const draft = { name: "手動輸入名稱", purchaseAmount: "", currency: "TWD", purchaseDate: "2026-08-25", warrantyExpiryDate: "", categoryId: "1", note: "手動備註" };

describe("photo auto-fill frontend flow", () => {
  it("retains both the photo and manual form values when analysis fails", async () => {
    const result = await preparePhotoAutofill({ photo, draft, categories: [{ id: 1, name: "3C" }], analyze: async () => { throw new Error("分析服務暫時不可用"); } });
    expect(result).toEqual({ state: "manual", photo, draft, error: "分析服務暫時不可用" });
  });

  it("allows a low-confidence suggestion to be manually overridden before a final save", async () => {
    const result = await preparePhotoAutofill({
      photo, draft, categories: [{ id: 1, name: "3C" }, { id: 2, name: "手錶" }],
      analyze: async () => ({ name: "可能是手錶", categoryName: "手錶", brand: null, model: null, purchaseAmount: null, currency: null, purchaseDate: null, warrantyExpiryDate: null, note: null, confidence: "low", evidence: ["圓形錶面"] }),
    });
    expect(result.state).toBe("suggested");
    if (result.state === "suggested") {
      const payloadToSave = { ...result.draft, name: "手動確認的旅行手錶", note: "手動修正備註" };
      expect(payloadToSave).toMatchObject({ name: "手動確認的旅行手錶", note: "手動修正備註", categoryId: "2" });
    }
  });
});
