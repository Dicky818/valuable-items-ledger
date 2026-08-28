import {
  date,
  decimal,
  index,
  int,
  json,
  mysqlEnum,
  mysqlTable,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";

/**
 * Core user table backing auth flow.
 * Extend this file with additional tables as your product grows.
 * Columns use camelCase to match both database fields and generated types.
 */
export const users = mysqlTable("users", {
  /**
   * Surrogate primary key. Auto-incremented numeric value managed by the database.
   * Use this for relations between tables.
   */
  id: int("id").autoincrement().primaryKey(),
  /** Manus OAuth identifier (openId) returned from the OAuth callback. Unique per user. */
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  preferredCurrency: varchar("preferredCurrency", { length: 3 }).notNull().default("TWD"),
  warrantyReminderDays: int("warrantyReminderDays").notNull().default(30),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

export const itemStatusValues = ["owned", "sold", "gifted", "lost"] as const;

export const categories = mysqlTable(
  "categories",
  {
    id: int("id").autoincrement().primaryKey(),
    userId: int("userId").references(() => users.id, { onDelete: "cascade" }),
    ownerKey: int("ownerKey").notNull().default(0),
    name: varchar("name", { length: 50 }).notNull(),
    isSystem: int("isSystem").notNull().default(0),
    sortOrder: int("sortOrder").notNull().default(0),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("categories_owner_name_unique").on(table.ownerKey, table.name),
    index("categories_user_idx").on(table.userId),
  ],
);

export const receiptDocuments = mysqlTable(
  "receipt_documents",
  {
    id: int("id").autoincrement().primaryKey(),
    userId: int("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    fileKey: text("fileKey").notNull(),
    contentType: varchar("contentType", { length: 64 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [index("receipt_documents_owner_idx").on(table.userId)],
);

type StoredReceiptFieldConfidence = {
  merchantName: "high" | "medium" | "low";
  purchaseAmount: "high" | "medium" | "low";
  currency: "high" | "medium" | "low";
  purchaseDate: "high" | "medium" | "low";
};

type StoredReceiptLine = {
  name: string;
  quantity: number;
  purchaseAmount: number | null;
  fieldConfidence: { name: "high" | "medium" | "low"; purchaseAmount: "high" | "medium" | "low" };
  evidence: string[];
};

export const receiptAnalysisHistory = mysqlTable(
  "receipt_analysis_history",
  {
    id: int("id").autoincrement().primaryKey(),
    userId: int("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    receiptDocumentId: int("receiptDocumentId").references(() => receiptDocuments.id, { onDelete: "set null" }),
    source: mysqlEnum("source", ["capture", "saved_proof"]).notNull().default("capture"),
    merchantName: varchar("merchantName", { length: 120 }),
    purchaseAmount: decimal("purchaseAmount", { precision: 12, scale: 2 }),
    currency: varchar("currency", { length: 3 }),
    purchaseDate: date("purchaseDate"),
    lineItems: json("lineItems").$type<StoredReceiptLine[] | null>(),
    fieldConfidence: json("fieldConfidence").$type<StoredReceiptFieldConfidence>().notNull(),
    confidence: mysqlEnum("confidence", ["high", "medium", "low"]).notNull(),
    evidence: json("evidence").$type<string[]>().notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("receipt_analysis_history_owner_created_idx").on(table.userId, table.createdAt),
    index("receipt_analysis_history_document_idx").on(table.receiptDocumentId),
  ],
);

export const items = mysqlTable(
  "items",
  {
    id: int("id").autoincrement().primaryKey(),
    userId: int("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    categoryId: int("categoryId")
      .notNull()
      .references(() => categories.id),
    name: varchar("name", { length: 100 }).notNull(),
    merchantName: varchar("merchantName", { length: 120 }),
    purchaseAmount: decimal("purchaseAmount", { precision: 12, scale: 2 }).notNull(),
    currency: varchar("currency", { length: 3 }).notNull().default("TWD"),
    purchaseDate: date("purchaseDate").notNull(),
    warrantyExpiryDate: date("warrantyExpiryDate"),
    status: mysqlEnum("status", itemStatusValues).notNull().default("owned"),
    note: text("note"),
    customFields: json("customFields").$type<Record<string, string>>(),
    imageKey: text("imageKey"),
    imageUrl: text("imageUrl"),
    receiptDocumentId: int("receiptDocumentId").references(() => receiptDocuments.id, { onDelete: "set null" }),
    deletedAt: timestamp("deletedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    index("items_owner_active_idx").on(table.userId, table.deletedAt, table.status),
    index("items_owner_purchase_date_idx").on(table.userId, table.purchaseDate),
    index("items_owner_price_idx").on(table.userId, table.purchaseAmount),
    index("items_owner_category_idx").on(table.userId, table.categoryId),
  ],
);

export const exchangeRates = mysqlTable(
  "exchange_rates",
  {
    id: int("id").autoincrement().primaryKey(),
    baseCurrency: varchar("baseCurrency", { length: 3 }).notNull(),
    quoteCurrency: varchar("quoteCurrency", { length: 3 }).notNull(),
    rate: decimal("rate", { precision: 18, scale: 8 }).notNull(),
    rateDate: date("rateDate").notNull(),
    provider: varchar("provider", { length: 64 }).notNull().default("Frankfurter"),
    fetchedAt: timestamp("fetchedAt").defaultNow().notNull(),
  },
  table => [
    uniqueIndex("exchange_rate_pair_date_unique").on(table.baseCurrency, table.quoteCurrency, table.rateDate),
    index("exchange_rate_pair_fetched_idx").on(table.baseCurrency, table.quoteCurrency, table.fetchedAt),
  ],
);

export const itemPhotos = mysqlTable(
  "item_photos",
  {
    id: int("id").autoincrement().primaryKey(),
    itemId: int("itemId")
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    userId: int("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    imageKey: text("imageKey").notNull(),
    sortOrder: int("sortOrder").notNull().default(0),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("item_photos_item_order_idx").on(table.itemId, table.sortOrder),
    index("item_photos_owner_item_idx").on(table.userId, table.itemId),
  ],
);

export type Category = typeof categories.$inferSelect;
export type InsertCategory = typeof categories.$inferInsert;
export type Item = typeof items.$inferSelect;
export type InsertItem = typeof items.$inferInsert;
export type ItemPhoto = typeof itemPhotos.$inferSelect;
export type InsertItemPhoto = typeof itemPhotos.$inferInsert;
export type ReceiptDocument = typeof receiptDocuments.$inferSelect;
export type InsertReceiptDocument = typeof receiptDocuments.$inferInsert;
export type ReceiptAnalysisHistory = typeof receiptAnalysisHistory.$inferSelect;
export type InsertReceiptAnalysisHistory = typeof receiptAnalysisHistory.$inferInsert;
export type ExchangeRate = typeof exchangeRates.$inferSelect;
