import { describe, expect, it } from "vitest";
import { toInsuranceReportRows } from "./insuranceReport";

describe("insurance report mapping", () => {
  it("preserves insurance-relevant item, warranty, photo, valuation, and note fields", () => {
    const warrantyExpiryDate = new Date("2027-04-12T00:00:00Z");
    const rows = toInsuranceReportRows([{
      id: 9, name: "旅行手錶", categoryName: "手錶", purchaseDate: new Date("2025-01-10T00:00:00Z"), warrantyExpiryDate,
      status: "owned", purchaseAmount: "2500.50", currency: "TWD", note: "含盒裝與保卡", imageUrl: "https://example.test/watch.webp",
    }]);
    expect(rows).toEqual([expect.objectContaining({
      name: "旅行手錶", categoryName: "手錶", warrantyExpiryDate, purchaseAmount: "2500.50", currency: "TWD", note: "含盒裝與保卡", imageUrl: "https://example.test/watch.webp",
    })]);
  });
});
