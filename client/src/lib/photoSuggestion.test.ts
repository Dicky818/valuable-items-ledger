import { describe, expect, it } from "vitest";
import { applyPhotoAutofillSuggestion } from "./photoSuggestion";

const draft = { name: "", purchaseAmount: "", currency: "TWD", purchaseDate: "2026-08-25", warrantyExpiryDate: "", categoryId: "1", note: "" };

describe("photo auto-fill suggestion", () => {
  it("applies a low-confidence suggestion without preventing a manual override", () => {
    const suggested = applyPhotoAutofillSuggestion(draft, {
      name: "可能是手錶", categoryName: "手錶", brand: "Example", model: null,
      purchaseAmount: null, currency: null, purchaseDate: null, warrantyExpiryDate: null,
      note: "外觀近似腕錶", confidence: "low", evidence: ["圓形錶面"],
    }, [{ id: 1, name: "3C" }, { id: 2, name: "手錶" }]);
    expect(suggested).toMatchObject({ name: "可能是手錶", categoryId: "2", purchaseAmount: "", note: "Example 外觀近似腕錶" });
    expect({ ...suggested, name: "手動更正名稱", note: "手動更正備註" }).toMatchObject({ name: "手動更正名稱", note: "手動更正備註" });
  });
});
