import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const dbMocks = vi.hoisted(() => ({
  getAccessibleCategory: vi.fn(),
  getItemForUser: vi.fn(),
  createItemForUser: vi.fn(),
  createItemsFromReceiptForUser: vi.fn(),
  createReceiptAnalysisHistoryForUser: vi.fn(),
  getReceiptDocumentForItemForUser: vi.fn(),
  listReceiptAnalysisHistoryForItemForUser: vi.fn(),
  listRecentReceiptAnalysisHistoryForUser: vi.fn(),
  removeReceiptDocumentFromItemForUser: vi.fn(),
  updateItemForUser: vi.fn(),
  softDeleteItemsForUser: vi.fn(),
  restoreItemsForUser: vi.fn(),
  bulkUpdateItemsForUser: vi.fn(),
  getLedgerPreferencesForUser: vi.fn(),
  updateLedgerPreferencesForUser: vi.fn(),
  getWarrantyItemsForUser: vi.fn(),
  listItemsForUser: vi.fn(),
  getCategoriesForUser: vi.fn(),
}));
const financeMocks = vi.hoisted(() => ({ buildConvertedAssetSummary: vi.fn() }));
const visionMocks = vi.hoisted(() => ({ analyzeItemPhoto: vi.fn() }));
const receiptMocks = vi.hoisted(() => ({ analyzeReceipt: vi.fn() }));
const storageMocks = vi.hoisted(() => ({ storageGetSignedUrl: vi.fn(), storagePut: vi.fn() }));

vi.mock("./db", () => ({
  createCategoryForUser: vi.fn(),
  deleteCategoryForUser: vi.fn(),
  updateCategoryForUser: vi.fn(),
  getAssetStatsForUser: vi.fn(),
  ...dbMocks,
}));
vi.mock("./finance", () => financeMocks);
vi.mock("./itemVision", () => visionMocks);
vi.mock("./receiptVision", () => receiptMocks);
vi.mock("./storage", () => storageMocks);

import { appRouter } from "./routers";

const baseValues = {
  name: "Travel watch",
  purchaseAmount: 2500.5,
  purchaseDate: "2025-01-10",
  categoryId: 1,
  currency: "TWD",
  status: "owned" as const,
  note: "保留盒裝與保卡",
};

function createContext(userId = 7): TrpcContext {
  return {
    user: { id: userId, openId: `user-${userId}`, email: `user-${userId}@example.com`, name: `User ${userId}`, loginMethod: "manus", role: "user", createdAt: new Date(), updatedAt: new Date(), lastSignedIn: new Date() },
    req: {} as TrpcContext["req"], res: {} as TrpcContext["res"],
  };
}

describe("ledger router", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    dbMocks.getAccessibleCategory.mockResolvedValue({ id: 1, name: "手錶" });
    dbMocks.getItemForUser.mockResolvedValue({ item: { id: 9, userId: 7 }, categoryName: "手錶" });
    dbMocks.createItemForUser.mockResolvedValue(9);
    dbMocks.createItemsFromReceiptForUser.mockResolvedValue({ ids: [11, 12], receiptDocumentId: 3 });
    dbMocks.createReceiptAnalysisHistoryForUser.mockResolvedValue(44);
    dbMocks.getReceiptDocumentForItemForUser.mockResolvedValue({ id: 3, userId: 7, fileKey: "ledger/7/receipts/proof.webp", contentType: "image/webp" });
    dbMocks.removeReceiptDocumentFromItemForUser.mockResolvedValue(true);
    storageMocks.storagePut.mockResolvedValue({ key: "ledger/7/receipts/proof.webp" });
    storageMocks.storageGetSignedUrl.mockResolvedValue("https://signed.example/proof.webp");
    dbMocks.getLedgerPreferencesForUser.mockResolvedValue({ preferredCurrency: "TWD", warrantyReminderDays: 30 });
    dbMocks.getWarrantyItemsForUser.mockResolvedValue([]);
    dbMocks.listItemsForUser.mockResolvedValue([]);
    dbMocks.getCategoriesForUser.mockResolvedValue([{ id: 1, name: "手錶" }, { id: 2, name: "其他" }]);
    dbMocks.listReceiptAnalysisHistoryForItemForUser.mockResolvedValue([]);
    dbMocks.listRecentReceiptAnalysisHistoryForUser.mockResolvedValue([]);
    financeMocks.buildConvertedAssetSummary.mockResolvedValue({ baseCurrency: "TWD", total: 2500.5, categories: [{ categoryId: 1, name: "手錶", total: 2500.5, count: 1 }], rates: [], unavailableCurrencies: [] });
  });

  it("returns only IDs actually moved by this delete for the client's undo", async () => {
    dbMocks.softDeleteItemsForUser.mockResolvedValueOnce([10]);
    const result=await appRouter.createCaller(createContext(7)).ledger.items.delete({ids:[9,10]});
    expect(result.movedIds).toEqual([10]);expect(dbMocks.softDeleteItemsForUser).toHaveBeenCalledWith(7,[9,10]);
  });
  it("creates a valid item under the authenticated user and converts purchase dates safely", async () => {
    const caller = appRouter.createCaller(createContext(7));
    await expect(caller.ledger.items.create({ values: baseValues, image: null })).resolves.toEqual({ id: 9 });
    expect(dbMocks.getAccessibleCategory).toHaveBeenCalledWith(7, 1);
    expect(dbMocks.createItemForUser).toHaveBeenCalledWith(7, expect.objectContaining({ name: "Travel watch", purchaseAmount: "2500.5", purchaseDate: expect.any(Date), warrantyExpiryDate: null, imageKey: null, imageUrl: null }));
  });

  it("analyzes a compressed photo using only the authenticated user's category choices", async () => {
    visionMocks.analyzeItemPhoto.mockResolvedValue({ name: "旅行手錶", categoryName: "手錶", brand: "Example", model: null, purchaseAmount: null, currency: null, purchaseDate: null, warrantyExpiryDate: null, note: "錶面可見", confidence: "medium", evidence: ["錶面文字"] });
    const caller = appRouter.createCaller(createContext(7));
    const result = await caller.ledger.items.analyzePhoto({ image: { contentType: "image/webp", dataUrl: "data:image/webp;base64,AAAAAAAAAAAAAAAAAAAAAAAA" } });
    expect(result.name).toBe("旅行手錶");
    expect(dbMocks.getCategoriesForUser).toHaveBeenCalledWith(7);
    expect(visionMocks.analyzeItemPhoto).toHaveBeenCalledWith(expect.objectContaining({ categoryNames: ["手錶", "其他"] }));
  });

  it("extracts structured receipt fields and saves a text-only history only with explicit consent", async () => {
    const suggestion = { merchantName: "範例商店", purchaseAmount: 1299, currency: "TWD", purchaseDate: "2025-01-10", lineItems: [{ name: "收據明細品項", quantity: 1, purchaseAmount: 1299, fieldConfidence: { name: "high", purchaseAmount: "medium" }, evidence: ["商品列"] }], fieldConfidence: { merchantName: "high", purchaseAmount: "high", currency: "high", purchaseDate: "medium" }, confidence: "high" as const, evidence: ["收據抬頭", "總計"] };
    receiptMocks.analyzeReceipt.mockResolvedValue(suggestion);
    const caller = appRouter.createCaller(createContext(7));
    const result = await caller.ledger.items.analyzeReceipt({ image: { contentType: "image/webp", dataUrl: "data:image/webp;base64,AAAAAAAAAAAAAAAAAAAAAAAA" }, saveHistory: true });
    expect(result).toMatchObject({ merchantName: "範例商店", purchaseAmount: 1299, purchaseDate: "2025-01-10" });
    expect(result.historyId).toBe(44);
    expect(receiptMocks.analyzeReceipt).toHaveBeenCalledWith(expect.objectContaining({ dataUrl: expect.stringContaining("data:image/webp") }));
    expect(dbMocks.createReceiptAnalysisHistoryForUser).toHaveBeenCalledWith(7, suggestion, { source: "capture" });
    expect(dbMocks.createItemForUser).not.toHaveBeenCalled();
  });

  it("does not persist a receipt history record unless the user explicitly opts in", async () => {
    receiptMocks.analyzeReceipt.mockResolvedValue({ merchantName: null, purchaseAmount: null, currency: null, purchaseDate: null, lineItems: [], fieldConfidence: { merchantName: "low", purchaseAmount: "low", currency: "low", purchaseDate: "low" }, confidence: "low", evidence: [] });
    const caller = appRouter.createCaller(createContext(7));
    await caller.ledger.items.analyzeReceipt({ image: { contentType: "image/webp", dataUrl: "data:image/webp;base64,AAAAAAAAAAAAAAAAAAAAAAAA" }, saveHistory: false });
    expect(dbMocks.createReceiptAnalysisHistoryForUser).not.toHaveBeenCalled();
  });

  it("creates only confirmed receipt lines and stores one private proof when explicitly requested", async () => {
    const caller = appRouter.createCaller(createContext(7));
    const receipt = { contentType: "image/webp" as const, dataUrl: "data:image/webp;base64,AAAAAAAAAAAAAAAAAAAAAAAA" };
    await expect(caller.ledger.items.createFromReceipt({ items: [baseValues, { ...baseValues, name: "Second item", purchaseAmount: 1200 }], receipt, saveReceipt: true })).resolves.toEqual({ created: 2, ids: [11, 12], receiptSaved: true });
    expect(storageMocks.storagePut).toHaveBeenCalledWith(expect.stringContaining("ledger/7/receipts/"), expect.any(Buffer), "image/webp");
    expect(dbMocks.createItemsFromReceiptForUser).toHaveBeenCalledWith(7, [expect.objectContaining({ name: "Travel watch", imageKey: null }), expect.objectContaining({ name: "Second item", imageKey: null })], { fileKey: "ledger/7/receipts/proof.webp", contentType: "image/webp" });
  });

  it("preserves both the item photo and separate opt-in receipt using owner storage keys", async () => {
    storageMocks.storagePut.mockResolvedValueOnce({key:"ledger/7/receipts/r.png"}).mockResolvedValueOnce({key:"ledger/7/i.png"});
    const img = {contentType:"image/png" as const, dataUrl:"data:image/png;base64,AAAAAAAAAAAAAAAAAAAAAAAA"};
    await appRouter.createCaller(createContext(7)).ledger.items.createFromReceipt({items:[baseValues], itemPhoto:img, receipt:img, saveReceipt:true});
    expect(dbMocks.createItemsFromReceiptForUser).toHaveBeenCalledWith(7,[expect.objectContaining({imageKey:"ledger/7/i.png",imageUrl:null})],{fileKey:"ledger/7/receipts/r.png",contentType:"image/png"});
  });
  it("rejects an offline replay when the signed-in account changed, before writing anything", async () => {
    await expect(appRouter.createCaller(createContext(7)).ledger.items.create({values:baseValues, expectedOwnerId:8})).rejects.toMatchObject({code:"FORBIDDEN"});
    expect(dbMocks.createItemForUser).not.toHaveBeenCalled(); expect(storageMocks.storagePut).not.toHaveBeenCalled();
  });
  it("normalizes an empty warranty date when creating an item with a receipt proof", async () => {
    dbMocks.createItemsFromReceiptForUser.mockResolvedValueOnce({ ids: [13], receiptDocumentId: null });
    const caller = appRouter.createCaller(createContext(7));
    await expect(caller.ledger.items.createFromReceipt({ items: [{ ...baseValues, warrantyExpiryDate: "" }], receipt: null, saveReceipt: false })).resolves.toMatchObject({ created: 1 });
    expect(dbMocks.createItemsFromReceiptForUser).toHaveBeenCalledWith(7, [expect.objectContaining({ warrantyExpiryDate: null })], undefined);
  });

  it("does not save a proof without explicit consent and restricts proof access to the authenticated owner", async () => {
    const caller = appRouter.createCaller(createContext(7));
    await caller.ledger.items.createFromReceipt({ items: [baseValues], receipt: null, saveReceipt: false });
    expect(storageMocks.storagePut).not.toHaveBeenCalled();
    await expect(caller.ledger.items.receipt.get({ itemId: 9 })).resolves.toEqual({ id: 3, contentType: "image/webp", url: "https://signed.example/proof.webp" });
    expect(dbMocks.getReceiptDocumentForItemForUser).toHaveBeenCalledWith(7, 9);
    await expect(caller.ledger.items.receipt.remove({ itemId: 9 })).resolves.toEqual({ success: true });
    expect(dbMocks.removeReceiptDocumentFromItemForUser).toHaveBeenCalledWith(7, 9);
  });

  it("scopes receipt history list queries to the authenticated user", async () => {
    const caller = appRouter.createCaller(createContext(7));
    await caller.ledger.items.receipt.history({ itemId: 9 });
    await caller.ledger.items.receiptHistory();
    expect(dbMocks.listReceiptAnalysisHistoryForItemForUser).toHaveBeenCalledWith(7, 9);
    expect(dbMocks.listRecentReceiptAnalysisHistoryForUser).toHaveBeenCalledWith(7);
  });

  it("reanalyzes only the authenticated owner's saved proof and records a new history suggestion", async () => {
    const suggestion = { merchantName: "重新分析商店", purchaseAmount: 680, currency: "TWD", purchaseDate: "2026-08-20", lineItems: [], fieldConfidence: { merchantName: "medium", purchaseAmount: "high", currency: "high", purchaseDate: "low" }, confidence: "medium" as const, evidence: ["總計"] };
    receiptMocks.analyzeReceipt.mockResolvedValue(suggestion);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), { status: 200 })));
    const caller = appRouter.createCaller(createContext(7));
    await expect(caller.ledger.items.receipt.reanalyze({ itemId: 9 })).resolves.toMatchObject({ merchantName: "重新分析商店", historyId: 44 });
    expect(dbMocks.getReceiptDocumentForItemForUser).toHaveBeenCalledWith(7, 9);
    expect(receiptMocks.analyzeReceipt).toHaveBeenCalledWith(expect.objectContaining({ dataUrl: expect.stringContaining("data:image/webp;base64") }));
    expect(dbMocks.createReceiptAnalysisHistoryForUser).toHaveBeenCalledWith(7, suggestion, { source: "saved_proof", receiptDocumentId: 3 });
  });

  it("persists custom fields through create, update, and owner-scoped list data flows", async () => {
    const values = { ...baseValues, customFields: { 序號: "SN-2026-001", 存放位置: "書房保險箱" } };
    dbMocks.listItemsForUser.mockResolvedValue([{ item: { id: 9, userId: 7, customFields: values.customFields }, categoryName: "手錶" }]);
    const caller = appRouter.createCaller(createContext(7));
    await caller.ledger.items.create({ values, image: null });
    await caller.ledger.items.update({ id: 9, values, image: null });
    const listed = await caller.ledger.items.list();
    expect(dbMocks.createItemForUser).toHaveBeenCalledWith(7, expect.objectContaining({ customFields: values.customFields }));
    expect(dbMocks.updateItemForUser).toHaveBeenCalledWith(7, 9, expect.objectContaining({ customFields: values.customFields }));
    expect(listed[0].customFields).toEqual(values.customFields);
  });

  it("returns a controlled failure when photo analysis is unavailable without changing any item", async () => {
    visionMocks.analyzeItemPhoto.mockRejectedValue(new Error("照片分析暫時不可用"));
    const caller = appRouter.createCaller(createContext(7));
    await expect(caller.ledger.items.analyzePhoto({ image: { contentType: "image/webp", dataUrl: "data:image/webp;base64,AAAAAAAAAAAAAAAAAAAAAAAA" } })).rejects.toThrow("照片分析暫時不可用");
    expect(dbMocks.createItemForUser).not.toHaveBeenCalled();
  });

  it("keeps photo analysis separate from creation so a manual override is the saved value", async () => {
    visionMocks.analyzeItemPhoto.mockResolvedValue({ name: "可能是手錶", categoryName: "手錶", brand: null, model: null, purchaseAmount: null, currency: null, purchaseDate: null, warrantyExpiryDate: null, note: null, confidence: "low", evidence: ["圓形錶面"] });
    const caller = appRouter.createCaller(createContext(7));
    await caller.ledger.items.analyzePhoto({ image: { contentType: "image/webp", dataUrl: "data:image/webp;base64,AAAAAAAAAAAAAAAAAAAAAAAA" } });
    await caller.ledger.items.create({ values: { ...baseValues, name: "手動確認的旅行手錶", note: "手動更正備註" }, image: null });
    expect(dbMocks.createItemForUser).toHaveBeenCalledWith(7, expect.objectContaining({ name: "手動確認的旅行手錶", note: "手動更正備註" }));
  });

  it("rejects invalid amount, future purchase date, mismatched image, and invalid warranty dates", async () => {
    const caller = appRouter.createCaller(createContext(7));
    await expect(caller.ledger.items.create({ values: { ...baseValues, purchaseAmount: 0 }, image: null })).rejects.toThrow();
    await expect(caller.ledger.items.create({ values: { ...baseValues, purchaseDate: "2999-01-01" }, image: null })).rejects.toThrow();
    await expect(caller.ledger.items.create({ values: baseValues, image: { contentType: "image/webp", dataUrl: "data:image/png;base64,AAAAAAAAAAAAAAAAAAAAAAAA" } })).rejects.toThrow("照片資料格式不正確");
    await expect(caller.ledger.items.create({ values: { ...baseValues, warrantyExpiryDate: "2025-01-09" }, image: null })).rejects.toThrow("保固到期日不可早於購買日期");
    expect(dbMocks.createItemForUser).not.toHaveBeenCalled();
  });

  it("passes the authenticated owner id into update, recycle, restore, and batch operations", async () => {
    const caller = appRouter.createCaller(createContext(7));
    await caller.ledger.items.update({ id: 9, values: { ...baseValues, name: "Updated watch" }, image: null });
    await caller.ledger.items.delete({ ids: [9, 10] });
    await caller.ledger.items.restore({ ids: [9] });
    await caller.ledger.items.bulkUpdate({ ids: [9, 10], categoryId: 1, status: "sold" });
    expect(dbMocks.getItemForUser).toHaveBeenCalledWith(7, 9);
    expect(dbMocks.updateItemForUser).toHaveBeenCalledWith(7, 9, expect.objectContaining({ name: "Updated watch" }));
    expect(dbMocks.softDeleteItemsForUser).toHaveBeenCalledWith(7, [9, 10]);
    expect(dbMocks.restoreItemsForUser).toHaveBeenCalledWith(7, [9]);
    expect(dbMocks.bulkUpdateItemsForUser).toHaveBeenCalledWith(7, [9, 10], { categoryId: 1, status: "sold" });
  });

  it("rejects a category that the authenticated user cannot access", async () => {
    dbMocks.getAccessibleCategory.mockResolvedValueOnce(undefined);
    const caller = appRouter.createCaller(createContext(7));
    await expect(caller.ledger.items.create({ values: { ...baseValues, categoryId: 999 }, image: null })).rejects.toThrow("找不到可用分類");
    expect(dbMocks.createItemForUser).not.toHaveBeenCalled();
  });

  it("validates every CSV import row before creating records", async () => {
    const caller = appRouter.createCaller(createContext(7));
    await expect(caller.ledger.items.importRows({ rows: [baseValues, { ...baseValues, name: "Second item", purchaseAmount: 1200 }] })).resolves.toEqual({ imported: 2 });
    expect(dbMocks.createItemForUser).toHaveBeenCalledTimes(2);
    vi.clearAllMocks();
    await expect(caller.ledger.items.importRows({ rows: [{ ...baseValues, warrantyExpiryDate: "2025-01-09" }] })).rejects.toThrow();
    expect(dbMocks.createItemForUser).not.toHaveBeenCalled();
  });

  it("keeps basis currency preferences scoped to the authenticated user", async () => {
    const caller = appRouter.createCaller(createContext(7));
    await expect(caller.ledger.preferences.update({ preferredCurrency: "USD", warrantyReminderDays: 45 })).resolves.toEqual({ success: true });
    expect(dbMocks.updateLedgerPreferencesForUser).toHaveBeenCalledWith(7, { preferredCurrency: "USD", warrantyReminderDays: 45 });
  });

  it("passes warranty status and the configured reminder window into the owner-scoped item query", async () => {
    const caller = appRouter.createCaller(createContext(7));
    await caller.ledger.items.list({ warrantyStatus: "upcoming", warrantyWindowDays: 45 });
    expect(dbMocks.listItemsForUser).toHaveBeenCalledWith(7, expect.objectContaining({ warrantyStatus: "upcoming", warrantyWindowDays: 45 }));
  });

  it("returns converted estimates and upcoming warranty records on the dashboard", async () => {
    const inTenDays = new Date(Date.now() + 10 * 86_400_000);
    dbMocks.getWarrantyItemsForUser.mockResolvedValue([{ item: { id: 9, name: "Travel watch", warrantyExpiryDate: inTenDays }, categoryName: "手錶" }]);
    const caller = appRouter.createCaller(createContext(7));
    const dashboard = await caller.ledger.items.dashboard();
    expect(financeMocks.buildConvertedAssetSummary).toHaveBeenCalledWith(expect.any(Array), "TWD");
    expect(dashboard.converted.total).toBe(2500.5);
    expect(dashboard.converted.categories).toEqual([{ categoryId: 1, name: "手錶", total: 2500.5, count: 1 }]);
    expect(dashboard.warranty.upcoming).toHaveLength(1);
    expect(dashboard.warranty.overdue).toHaveLength(0);
  });
});
