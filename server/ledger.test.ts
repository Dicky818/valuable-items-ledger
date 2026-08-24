import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const dbMocks = vi.hoisted(() => ({
  getAccessibleCategory: vi.fn(),
  getItemForUser: vi.fn(),
  getItemPhotosForUser: vi.fn(),
  addItemPhotosForUser: vi.fn(),
  deleteItemPhotoForUser: vi.fn(),
  createItemForUser: vi.fn(),
  updateItemForUser: vi.fn(),
  softDeleteItemsForUser: vi.fn(),
  restoreItemsForUser: vi.fn(),
  bulkUpdateItemsForUser: vi.fn(),
  getLedgerPreferencesForUser: vi.fn(),
  updateLedgerPreferencesForUser: vi.fn(),
  getWarrantyItemsForUser: vi.fn(),
  listItemsForUser: vi.fn(),
}));
const financeMocks = vi.hoisted(() => ({ buildConvertedAssetSummary: vi.fn() }));
const storageMocks = vi.hoisted(() => ({ storageGetSignedUrl: vi.fn(), storagePut: vi.fn() }));

vi.mock("./db", () => ({
  getCategoriesForUser: vi.fn(),
  createCategoryForUser: vi.fn(),
  deleteCategoryForUser: vi.fn(),
  updateCategoryForUser: vi.fn(),
  getAssetStatsForUser: vi.fn(),
  ...dbMocks,
}));
vi.mock("./finance", () => financeMocks);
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
    dbMocks.getItemPhotosForUser.mockResolvedValue([]);
    dbMocks.addItemPhotosForUser.mockResolvedValue([]);
    dbMocks.createItemForUser.mockResolvedValue(9);
    dbMocks.getLedgerPreferencesForUser.mockResolvedValue({ preferredCurrency: "TWD", warrantyReminderDays: 30 });
    dbMocks.getWarrantyItemsForUser.mockResolvedValue([]);
    dbMocks.listItemsForUser.mockResolvedValue([]);
    financeMocks.buildConvertedAssetSummary.mockResolvedValue({ baseCurrency: "TWD", total: 2500.5, categories: [{ categoryId: 1, name: "手錶", total: 2500.5, count: 1 }], rates: [], unavailableCurrencies: [] });
    storageMocks.storageGetSignedUrl.mockResolvedValue("https://signed.example.test/image.webp");
    storageMocks.storagePut.mockResolvedValue({ key: "ledger/7/photo.webp", url: "/manus-storage/ledger/7/photo.webp" });
  });

  it("creates a valid item under the authenticated user and converts purchase dates safely", async () => {
    const caller = appRouter.createCaller(createContext(7));
    await expect(caller.ledger.items.create({ values: baseValues, image: null })).resolves.toEqual({ id: 9 });
    expect(dbMocks.getAccessibleCategory).toHaveBeenCalledWith(7, 1);
    expect(dbMocks.createItemForUser).toHaveBeenCalledWith(7, expect.objectContaining({ name: "Travel watch", purchaseAmount: "2500.5", purchaseDate: expect.any(Date), warrantyExpiryDate: null, imageKey: null, imageUrl: null }));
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

  it("scopes item detail and multiple private photo uploads to the authenticated owner", async () => {
    const caller = appRouter.createCaller(createContext(7));
    dbMocks.getItemPhotosForUser.mockResolvedValue([{ id: 4, itemId: 9, userId: 7, imageKey: "ledger/7/old.webp", sortOrder: 0 }]);
    const detail = await caller.ledger.items.detail({ id: 9 });
    expect(dbMocks.getItemForUser).toHaveBeenCalledWith(7, 9);
    expect(dbMocks.getItemPhotosForUser).toHaveBeenCalledWith(7, 9);
    expect(detail.photos[0]?.imageUrl).toBe("https://signed.example.test/image.webp");
    await caller.ledger.items.addPhotos({ id: 9, images: [{ contentType: "image/webp", dataUrl: "data:image/webp;base64,AAAAAAAAAAAAAAAAAAAAAAAA" }] });
    expect(dbMocks.addItemPhotosForUser).toHaveBeenCalledWith(7, 9, ["ledger/7/photo.webp"]);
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
