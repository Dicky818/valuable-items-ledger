import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import {
  categories,
  exchangeRates,
  items,
  receiptAnalysisHistory,
  receiptDocuments,
  type InsertCategory,
  type InsertItem,
  type InsertUser,
  users,
} from "../drizzle/schema";
import type { ReceiptSuggestion } from "./receiptVision";
import { ENV } from './_core/env';

let _db: ReturnType<typeof drizzle> | null = null;

// Lazily create the drizzle instance so local tooling can run without a DB.
export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      _db = drizzle(process.env.DATABASE_URL);
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
    }
  }
  return _db;
}

export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) {
    throw new Error("User openId is required for upsert");
  }

  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot upsert user: database not available");
    return;
  }

  try {
    const values: InsertUser = {
      openId: user.openId,
    };
    const updateSet: Record<string, unknown> = {};

    const textFields = ["name", "email", "loginMethod"] as const;
    type TextField = (typeof textFields)[number];

    const assignNullable = (field: TextField) => {
      const value = user[field];
      if (value === undefined) return;
      const normalized = value ?? null;
      values[field] = normalized;
      updateSet[field] = normalized;
    };

    textFields.forEach(assignNullable);

    if (user.lastSignedIn !== undefined) {
      values.lastSignedIn = user.lastSignedIn;
      updateSet.lastSignedIn = user.lastSignedIn;
    }
    if (user.role !== undefined) {
      values.role = user.role;
      updateSet.role = user.role;
    } else if (user.openId === ENV.ownerOpenId) {
      values.role = 'admin';
      updateSet.role = 'admin';
    }

    if (!values.lastSignedIn) {
      values.lastSignedIn = new Date();
    }

    if (Object.keys(updateSet).length === 0) {
      updateSet.lastSignedIn = new Date();
    }

    await db.insert(users).values(values).onDuplicateKeyUpdate({
      set: updateSet,
    });
  } catch (error) {
    console.error("[Database] Failed to upsert user:", error);
    throw error;
  }
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot get user: database not available");
    return undefined;
  }

  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);

  return result.length > 0 ? result[0] : undefined;
}

export async function getLedgerPreferencesForUser(userId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const result = await db
    .select({ preferredCurrency: users.preferredCurrency, warrantyReminderDays: users.warrantyReminderDays })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return result[0] ?? { preferredCurrency: "TWD", warrantyReminderDays: 30 };
}

export async function updateLedgerPreferencesForUser(
  userId: number,
  values: { preferredCurrency?: string; warrantyReminderDays?: number },
) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  await db.update(users).set(values).where(eq(users.id, userId));
}

const defaultCategories = ["3C", "手錶", "鞋服", "皮件／錢包", "其他"];

export type LedgerFilters = {
  search?: string;
  categoryIds?: number[];
  statuses?: ("owned" | "sold" | "gifted" | "lost")[];
  minAmount?: number;
  maxAmount?: number;
  startDate?: string;
  endDate?: string;
  warrantyStatus?: "overdue" | "upcoming" | "covered" | "none";
  warrantyWindowDays?: number;
  includeDeleted?: boolean;
  sortBy?: "purchaseDate" | "purchaseAmount" | "createdAt";
  sortDirection?: "asc" | "desc";
};

export async function ensureDefaultCategories() {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");

  const existing = await db
    .select({ name: categories.name })
    .from(categories)
    .where(eq(categories.isSystem, 1));
  const names = new Set(existing.map(category => category.name));
  const missing = defaultCategories
    .filter(name => !names.has(name))
    .map((name, index) => ({ name, ownerKey: 0, isSystem: 1, sortOrder: index + 1 }));

  if (missing.length > 0) {
    await db
      .insert(categories)
      .values(missing)
      .onDuplicateKeyUpdate({ set: { sortOrder: sql`VALUES(${categories.sortOrder})` } });
  }
}

export async function getCategoriesForUser(userId: number) {
  await ensureDefaultCategories();
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");

  return db
    .select()
    .from(categories)
    .where(or(eq(categories.isSystem, 1), eq(categories.userId, userId)))
    .orderBy(asc(categories.isSystem), asc(categories.sortOrder), asc(categories.name));
}

export async function getAccessibleCategory(userId: number, categoryId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");

  const result = await db
    .select()
    .from(categories)
    .where(
      and(
        eq(categories.id, categoryId),
        or(eq(categories.isSystem, 1), eq(categories.userId, userId)),
      ),
    )
    .limit(1);
  return result[0];
}

export async function createCategoryForUser(
  userId: number,
  values: Pick<InsertCategory, "name" | "sortOrder">,
) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const result = await db.insert(categories).values({
    userId,
    ownerKey: userId,
    name: values.name,
    sortOrder: values.sortOrder ?? 99,
    isSystem: 0,
  });
  return result[0].insertId;
}

export async function updateCategoryForUser(
  userId: number,
  categoryId: number,
  values: Pick<InsertCategory, "name" | "sortOrder">,
) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  await db
    .update(categories)
    .set(values)
    .where(and(eq(categories.id, categoryId), eq(categories.userId, userId), eq(categories.isSystem, 0)));
}

export async function deleteCategoryForUser(userId: number, categoryId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const usage = await db
    .select({ total: count(items.id) })
    .from(items)
    .where(and(eq(items.userId, userId), eq(items.categoryId, categoryId)));
  if ((usage[0]?.total ?? 0) > 0) {
    throw new Error("請先將此分類中的物品移至其他分類後再刪除。");
  }
  await db
    .delete(categories)
    .where(and(eq(categories.id, categoryId), eq(categories.userId, userId), eq(categories.isSystem, 0)));
}

function buildItemConditions(userId: number, filters: LedgerFilters) {
  const conditions: SQL[] = [eq(items.userId, userId)];
  if (!filters.includeDeleted) conditions.push(isNull(items.deletedAt));
  if (filters.categoryIds && filters.categoryIds.length > 0) {
    conditions.push(inArray(items.categoryId, filters.categoryIds));
  }
  if (filters.statuses && filters.statuses.length > 0) {
    conditions.push(inArray(items.status, filters.statuses));
  }
  if (filters.minAmount !== undefined) {
    conditions.push(gte(items.purchaseAmount, String(filters.minAmount)));
  }
  if (filters.maxAmount !== undefined) {
    conditions.push(lte(items.purchaseAmount, String(filters.maxAmount)));
  }
  if (filters.startDate) conditions.push(gte(items.purchaseDate, new Date(`${filters.startDate}T00:00:00`)));
  if (filters.endDate) conditions.push(lte(items.purchaseDate, new Date(`${filters.endDate}T23:59:59`)));
  if (filters.warrantyStatus) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const reminderEnd = new Date(today.getTime() + (filters.warrantyWindowDays ?? 30) * 86_400_000);
    conditions.push(eq(items.status, "owned"));
    if (filters.warrantyStatus === "overdue") conditions.push(and(isNotNull(items.warrantyExpiryDate), lt(items.warrantyExpiryDate, today))!);
    if (filters.warrantyStatus === "upcoming") conditions.push(and(isNotNull(items.warrantyExpiryDate), gte(items.warrantyExpiryDate, today), lte(items.warrantyExpiryDate, reminderEnd))!);
    if (filters.warrantyStatus === "covered") conditions.push(and(isNotNull(items.warrantyExpiryDate), gt(items.warrantyExpiryDate, reminderEnd))!);
    if (filters.warrantyStatus === "none") conditions.push(isNull(items.warrantyExpiryDate));
  }
  if (filters.search?.trim()) {
    const pattern = `%${filters.search.trim()}%`;
    conditions.push(or(like(items.name, pattern), like(items.note, pattern))!);
  }
  return conditions;
}

export async function listItemsForUser(userId: number, filters: LedgerFilters) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const sortField =
    filters.sortBy === "purchaseAmount"
      ? items.purchaseAmount
      : filters.sortBy === "createdAt"
        ? items.createdAt
        : items.purchaseDate;
  const order = filters.sortDirection === "asc" ? asc(sortField) : desc(sortField);

  return db
    .select({
      item: items,
      categoryName: categories.name,
      categoryIsSystem: categories.isSystem,
    })
    .from(items)
    .innerJoin(categories, eq(items.categoryId, categories.id))
    .where(and(...buildItemConditions(userId, filters)))
    .orderBy(order, desc(items.id))
    .limit(1500);
}

export async function getItemForUser(userId: number, itemId: number, includeDeleted = true) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const conditions: SQL[] = [eq(items.id, itemId), eq(items.userId, userId)];
  if (!includeDeleted) conditions.push(isNull(items.deletedAt));
  const result = await db
    .select({ item: items, categoryName: categories.name })
    .from(items)
    .innerJoin(categories, eq(items.categoryId, categories.id))
    .where(and(...conditions))
    .limit(1);
  return result[0];
}

export async function createItemForUser(userId: number, values: Omit<InsertItem, "userId">) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const result = await db.insert(items).values({ ...values, userId });
  return result[0].insertId;
}

export async function createItemsFromReceiptForUser(
  userId: number,
  values: Omit<InsertItem, "userId" | "receiptDocumentId">[],
  receipt?: { fileKey: string; contentType: string },
  receiptAnalysisId?: number,
) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  return db.transaction(async tx => {
    let receiptDocumentId: number | null = null;
    if (receipt) {
      const inserted = await tx.insert(receiptDocuments).values({ userId, ...receipt });
      receiptDocumentId = inserted[0].insertId;
      if (receiptAnalysisId) {
        await tx
          .update(receiptAnalysisHistory)
          .set({ receiptDocumentId })
          .where(and(eq(receiptAnalysisHistory.id, receiptAnalysisId), eq(receiptAnalysisHistory.userId, userId)));
      }
    }
    const ids: number[] = [];
    for (const row of values) {
      const inserted = await tx.insert(items).values({ ...row, userId, receiptDocumentId });
      ids.push(inserted[0].insertId);
    }
    return { ids, receiptDocumentId };
  });
}

export async function createReceiptAnalysisHistoryForUser(
  userId: number,
  suggestion: ReceiptSuggestion,
  options: { source: "capture" | "saved_proof"; receiptDocumentId?: number | null },
) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const inserted = await db.insert(receiptAnalysisHistory).values({
    userId,
    receiptDocumentId: options.receiptDocumentId ?? null,
    source: options.source,
    merchantName: suggestion.merchantName,
    purchaseAmount: suggestion.purchaseAmount === null ? null : String(suggestion.purchaseAmount),
    currency: suggestion.currency,
    purchaseDate: suggestion.purchaseDate ? new Date(`${suggestion.purchaseDate}T00:00:00`) : null,
    lineItems: suggestion.lineItems,
    fieldConfidence: suggestion.fieldConfidence,
    confidence: suggestion.confidence,
    evidence: suggestion.evidence,
  });
  return inserted[0].insertId;
}

export async function listRecentReceiptAnalysisHistoryForUser(userId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  return db
    .select({
      id: receiptAnalysisHistory.id,
      source: receiptAnalysisHistory.source,
      merchantName: receiptAnalysisHistory.merchantName,
      purchaseAmount: receiptAnalysisHistory.purchaseAmount,
      currency: receiptAnalysisHistory.currency,
      purchaseDate: receiptAnalysisHistory.purchaseDate,
      lineItems: receiptAnalysisHistory.lineItems,
      fieldConfidence: receiptAnalysisHistory.fieldConfidence,
      confidence: receiptAnalysisHistory.confidence,
      evidence: receiptAnalysisHistory.evidence,
      createdAt: receiptAnalysisHistory.createdAt,
    })
    .from(receiptAnalysisHistory)
    .where(eq(receiptAnalysisHistory.userId, userId))
    .orderBy(desc(receiptAnalysisHistory.createdAt), desc(receiptAnalysisHistory.id))
    .limit(30);
}

export async function listReceiptAnalysisHistoryForItemForUser(userId: number, itemId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  return db
    .select({
      id: receiptAnalysisHistory.id,
      source: receiptAnalysisHistory.source,
      merchantName: receiptAnalysisHistory.merchantName,
      purchaseAmount: receiptAnalysisHistory.purchaseAmount,
      currency: receiptAnalysisHistory.currency,
      purchaseDate: receiptAnalysisHistory.purchaseDate,
      lineItems: receiptAnalysisHistory.lineItems,
      fieldConfidence: receiptAnalysisHistory.fieldConfidence,
      confidence: receiptAnalysisHistory.confidence,
      evidence: receiptAnalysisHistory.evidence,
      createdAt: receiptAnalysisHistory.createdAt,
    })
    .from(receiptAnalysisHistory)
    .innerJoin(items, eq(receiptAnalysisHistory.receiptDocumentId, items.receiptDocumentId))
    .where(and(eq(items.userId, userId), eq(items.id, itemId), eq(receiptAnalysisHistory.userId, userId)))
    .orderBy(desc(receiptAnalysisHistory.createdAt), desc(receiptAnalysisHistory.id))
    .limit(30);
}

export async function getReceiptDocumentForItemForUser(userId: number, itemId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const result = await db
    .select({ document: receiptDocuments, itemId: items.id })
    .from(items)
    .innerJoin(receiptDocuments, eq(items.receiptDocumentId, receiptDocuments.id))
    .where(and(eq(items.userId, userId), eq(items.id, itemId), eq(receiptDocuments.userId, userId)))
    .limit(1);
  return result[0]?.document;
}

export async function removeReceiptDocumentFromItemForUser(userId: number, itemId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const document = await getReceiptDocumentForItemForUser(userId, itemId);
  if (!document) return false;
  await db.update(items).set({ receiptDocumentId: null }).where(and(eq(items.id, itemId), eq(items.userId, userId)));
  const references = await db.select({ id: items.id }).from(items).where(and(eq(items.userId, userId), eq(items.receiptDocumentId, document.id))).limit(1);
  if (references.length === 0) {
    await db.delete(receiptDocuments).where(and(eq(receiptDocuments.id, document.id), eq(receiptDocuments.userId, userId)));
  }
  return true;
}

export async function updateItemForUser(userId: number, itemId: number, values: Partial<Omit<InsertItem, "userId">>) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  await db.update(items).set(values).where(and(eq(items.id, itemId), eq(items.userId, userId)));
}

export async function softDeleteItemsForUser(userId: number, itemIds: number[]) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  return db.transaction(async tx => {
    const rows = await tx.select({id: items.id}).from(items)
      .where(and(eq(items.userId, userId), inArray(items.id, itemIds), isNull(items.deletedAt))).for("update");
    const movedIds = rows.map(row => row.id);
    if (movedIds.length) await tx.update(items).set({deletedAt:new Date()})
      .where(and(eq(items.userId,userId),inArray(items.id,movedIds),isNull(items.deletedAt)));
    return movedIds;
  });
}

export async function restoreItemsForUser(userId: number, itemIds: number[]) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  await db
    .update(items)
    .set({ deletedAt: null })
    .where(and(eq(items.userId, userId), inArray(items.id, itemIds)));
}

export async function bulkUpdateItemsForUser(
  userId: number,
  itemIds: number[],
  values: Partial<Pick<InsertItem, "categoryId" | "status">>,
) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  await db
    .update(items)
    .set(values)
    .where(and(eq(items.userId, userId), inArray(items.id, itemIds), isNull(items.deletedAt)));
}

export async function getAssetStatsForUser(userId: number, filters: LedgerFilters) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const baseFilters = { ...filters, includeDeleted: false };
  const historical = await db
    .select({
      currency: items.currency,
      total: sql<string>`COALESCE(SUM(${items.purchaseAmount}), 0)`,
      count: count(items.id),
    })
    .from(items)
    .where(and(...buildItemConditions(userId, baseFilters)))
    .groupBy(items.currency);
  const owned = await db
    .select({
      currency: items.currency,
      total: sql<string>`COALESCE(SUM(${items.purchaseAmount}), 0)`,
      count: count(items.id),
    })
    .from(items)
    .where(and(...buildItemConditions(userId, { ...baseFilters, statuses: ["owned"] })))
    .groupBy(items.currency);
  return { historical, owned };
}

export async function getWarrantyItemsForUser(userId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  return db
    .select({ item: items, categoryName: categories.name })
    .from(items)
    .innerJoin(categories, eq(items.categoryId, categories.id))
    .where(
      and(
        eq(items.userId, userId),
        eq(items.status, "owned"),
        isNull(items.deletedAt),
        isNotNull(items.warrantyExpiryDate),
      ),
    )
    .orderBy(asc(items.warrantyExpiryDate));
}
