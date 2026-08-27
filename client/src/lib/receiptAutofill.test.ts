import { describe, expect, it } from "vitest";
import { prepareReceiptAutofill } from "./receiptAutofill";

const photo = { dataUrl: "data:image/webp;base64,AAAAAAAAAAAAAAAAAAAAAAAA", contentType: "image/webp" as const };
const draft = { merchantName: "", purchaseAmount: "", currency: "TWD", purchaseDate: "2026-08-26", note: "" };

describe("receipt auto-fill flow", () => {
  it("pre-fills only clear merchant, total, currency and date suggestions", async () => {
    const result = await prepareReceiptAutofill({ photo, draft, analyze: async () => ({ merchantName: "範例商店", purchaseAmount: 1299, currency: "TWD", purchaseDate: "2025-01-10", lineItems: [{ name: "旅行手錶", quantity: 1, purchaseAmount: 1299, evidence: ["商品列"] }], confidence: "high", evidence: ["總計"] }) });
    expect(result).toMatchObject({ state: "suggested", draft: { merchantName: "範例商店", purchaseAmount: "1299", currency: "TWD", purchaseDate: "2025-01-10" } });
    expect(result).toMatchObject({ suggestion: { lineItems: [{ name: "旅行手錶", purchaseAmount: 1299 }] } });
  });

  it("preserves manual values when receipt extraction fails", async () => {
    const result = await prepareReceiptAutofill({ photo, draft: { ...draft, merchantName: "手動商家", purchaseAmount: "500" }, analyze: async () => { throw new Error("收據不清楚"); } });
    expect(result).toMatchObject({ state: "manual", error: "收據不清楚", draft: { merchantName: "手動商家", purchaseAmount: "500" } });
  });
});
