import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";

const dbMocks = vi.hoisted(() => ({
  getAccessibleCategory: vi.fn(),
  getItemForUser: vi.fn(),
  createItemForUser: vi.fn(),
  updateItemForUser: vi.fn(),
  softDeleteItemsForUser: vi.fn(),
  restoreItemsForUser: vi.fn(),
  bulkUpdateItemsForUser: vi.fn(),
}));

vi.mock("./db", () => ({
  getCategoriesForUser: vi.fn(),
  createCategoryForUser: vi.fn(),
  deleteCategoryForUser: vi.fn(),
  updateCategoryForUser: vi.fn(),
  getAssetStatsForUser: vi.fn(),
  listItemsForUser: vi.fn(),
  ...dbMocks,
}));

vi.mock("./storage", () => ({
  storageGetSignedUrl: vi.fn(),
  storagePut: vi.fn(),
}));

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
    user: {
      id: userId,
      openId: `user-${userId}`,
      email: `user-${userId}@example.com`,
      name: `User ${userId}`,
      loginMethod: "manus",
      role: "user",
      createdAt: new Date(),
      updatedAt: new Date(),
      lastSignedIn: new Date(),
    },
    req: {} as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  };
}

describe("ledger router", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    dbMocks.getAccessibleCategory.mockResolvedValue({ id: 1, name: "手錶" });
    dbMocks.getItemForUser.mockResolvedValue({ item: { id: 9, userId: 7 }, categoryName: "手錶" });
    dbMocks.createItemForUser.mockResolvedValue(9);
  });

  it("creates a valid item under the authenticated user and converts purchase dates safely", async () => {
    const caller = appRouter.createCaller(createContext(7));
    await expect(caller.ledger.items.create({ values: baseValues, image: null })).resolves.toEqual({ id: 9 });

    expect(dbMocks.getAccessibleCategory).toHaveBeenCalledWith(7, 1);
    expect(dbMocks.createItemForUser).toHaveBeenCalledWith(7, expect.objectContaining({
      name: "Travel watch",
      purchaseAmount: "2500.5",
      purchaseDate: expect.any(Date),
      imageKey: null,
      imageUrl: null,
    }));
  });

  it("rejects invalid date, amount, and mismatched image payloads before persistence", async () => {
    const caller = appRouter.createCaller(createContext(7));
    await expect(caller.ledger.items.create({ values: { ...baseValues, purchaseAmount: 0 }, image: null })).rejects.toThrow();
    await expect(caller.ledger.items.create({ values: { ...baseValues, purchaseDate: "2999-01-01" }, image: null })).rejects.toThrow();
    await expect(caller.ledger.items.create({
      values: baseValues,
      image: { contentType: "image/webp", dataUrl: "data:image/png;base64,AAAAAAAAAAAAAAAAAAAAAAAA" },
    })).rejects.toThrow("照片資料格式不正確");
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
    await expect(caller.ledger.items.importRows({ rows: [{ ...baseValues, purchaseDate: "2999-01-01" }] })).rejects.toThrow();
    expect(dbMocks.createItemForUser).not.toHaveBeenCalled();
  });
});
