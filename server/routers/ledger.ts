import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  bulkUpdateItemsForUser,
  createReceiptAnalysisHistoryForUser,
  createCategoryForUser,
  createItemForUser,
  createItemsFromReceiptForUser,
  deleteCategoryForUser,
  getAccessibleCategory,
  getAssetStatsForUser,
  getCategoriesForUser,
  getItemForUser,
  getLedgerPreferencesForUser,
  getReceiptDocumentForItemForUser,
  getWarrantyItemsForUser,
  listItemsForUser,
  listRecentReceiptAnalysisHistoryForUser,
  listReceiptAnalysisHistoryForItemForUser,
  restoreItemsForUser,
  removeReceiptDocumentFromItemForUser,
  softDeleteItemsForUser,
  updateCategoryForUser,
  updateLedgerPreferencesForUser,
  updateItemForUser,
} from "../db";
import { buildConvertedAssetSummary } from "../finance";
import { analyzeItemPhoto } from "../itemVision";
import { analyzeReceipt } from "../receiptVision";
import { type InsertItem, itemStatusValues } from "../../drizzle/schema";
import { storageGetSignedUrl, storagePut } from "../storage";
import { protectedProcedure, router } from "../_core/trpc";

const statusSchema = z.enum(itemStatusValues);
const itemIdSchema = z.number().int().positive();
const customFieldsSchema = z
  .record(z.string().trim().min(1, "自訂欄位名稱不可空白").max(40, "自訂欄位名稱最多 40 字"), z.string().trim().max(240, "自訂欄位內容最多 240 字"))
  .refine(values => Object.keys(values).length <= 12, "每件物品最多 12 個自訂欄位")
  .default({});
const purchaseDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "請使用 YYYY-MM-DD 日期格式")
  .refine(value => new Date(`${value}T00:00:00`).getTime() <= Date.now(), "購買日期不可晚於今天");
const warrantyExpiryDateSchema = z
  .union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "請使用 YYYY-MM-DD 日期格式"), z.null()])
  .optional()
  .transform(value => value === "" ? null : value);
const itemValuesSchema = z.object({
  name: z.string().trim().min(1, "請輸入物品名稱").max(100, "名稱最多 100 字"),
  merchantName: z.string().trim().max(120, "商家名稱最多 120 字").nullish(),
  purchaseAmount: z.coerce.number().positive("購買金額必須大於 0").max(9999999999.99),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "請使用三位 ISO 幣別代碼").default("TWD"),
  purchaseDate: purchaseDateSchema,
  categoryId: itemIdSchema,
  status: statusSchema.default("owned"),
  warrantyExpiryDate: warrantyExpiryDateSchema,
  note: z.string().trim().max(4000, "備註最多 4,000 字").nullish(),
  customFields: customFieldsSchema,
}).superRefine((values, ctx) => {
  if (values.warrantyExpiryDate && values.warrantyExpiryDate < values.purchaseDate) {
    ctx.addIssue({ code: "custom", path: ["warrantyExpiryDate"], message: "保固到期日不可早於購買日期。" });
  }
});
const imageSchema = z
  .object({
    dataUrl: z.string().min(32).max(8_000_000),
    contentType: z.enum(["image/jpeg", "image/png", "image/webp"]),
  })
  .nullable()
  .optional();

const filtersSchema = z.object({
  search: z.string().max(100).optional(),
  categoryIds: z.array(itemIdSchema).max(30).optional(),
  statuses: z.array(statusSchema).max(4).optional(),
  minAmount: z.coerce.number().nonnegative().optional(),
  maxAmount: z.coerce.number().positive().optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  warrantyStatus: z.enum(["overdue", "upcoming", "covered", "none"]).optional(),
  warrantyWindowDays: z.number().int().min(1).max(365).optional(),
  includeDeleted: z.boolean().optional(),
  sortBy: z.enum(["purchaseDate", "purchaseAmount", "createdAt"]).optional(),
  sortDirection: z.enum(["asc", "desc"]).optional(),
});

function badRequest(message: string) {
  return new TRPCError({ code: "BAD_REQUEST", message });
}

async function assertAccessibleCategory(userId: number, categoryId: number) {
  const category = await getAccessibleCategory(userId, categoryId);
  if (!category) throw badRequest("找不到可用分類，請重新選擇。");
}

async function uploadImage(
  userId: number,
  image: z.infer<typeof imageSchema>,
): Promise<Pick<InsertItem, "imageKey" | "imageUrl">> {
  if (!image) return { imageKey: null, imageUrl: null };
  const prefix = `data:${image.contentType};base64,`;
  if (!image.dataUrl.startsWith(prefix)) throw badRequest("照片資料格式不正確。");
  const buffer = Buffer.from(image.dataUrl.slice(prefix.length), "base64");
  if (buffer.length === 0 || buffer.length > 5 * 1024 * 1024) {
    throw badRequest("壓縮後的照片大小須介於 1 byte 與 5 MB 之間。");
  }
  const extension = image.contentType === "image/png" ? "png" : image.contentType === "image/jpeg" ? "jpg" : "webp";
  const stored = await storagePut(`ledger/${userId}/${crypto.randomUUID()}.${extension}`, buffer, image.contentType);
  return { imageKey: stored.key, imageUrl: null };
}

function validateImageForAnalysis(image: z.infer<typeof imageSchema>) {
  if (!image) throw badRequest("請先拍攝或選擇一張照片。");
  const prefix = `data:${image.contentType};base64,`;
  if (!image.dataUrl.startsWith(prefix)) throw badRequest("照片資料格式不正確。");
  const buffer = Buffer.from(image.dataUrl.slice(prefix.length), "base64");
  if (buffer.length === 0 || buffer.length > 5 * 1024 * 1024) {
    throw badRequest("壓縮後的照片大小須介於 1 byte 與 5 MB 之間。");
  }
  return image;
}

async function uploadReceiptProof(userId: number, receipt: z.infer<typeof imageSchema>) {
  const image = validateImageForAnalysis(receipt);
  const prefix = `data:${image.contentType};base64,`;
  const buffer = Buffer.from(image.dataUrl.slice(prefix.length), "base64");
  const extension = image.contentType === "image/png" ? "png" : image.contentType === "image/jpeg" ? "jpg" : "webp";
  const stored = await storagePut(`ledger/${userId}/receipts/${crypto.randomUUID()}.${extension}`, buffer, image.contentType);
  return { fileKey: stored.key, contentType: image.contentType };
}

function toInsertItem(values: z.infer<typeof itemValuesSchema>): Omit<InsertItem, "userId" | "receiptDocumentId"> {
  return {
    ...values,
    purchaseAmount: String(values.purchaseAmount),
    purchaseDate: new Date(`${values.purchaseDate}T00:00:00`),
    warrantyExpiryDate: values.warrantyExpiryDate ? new Date(`${values.warrantyExpiryDate}T00:00:00`) : null,
    merchantName: values.merchantName || null,
    note: values.note || null,
    imageKey: null,
    imageUrl: null,
  };
}

export const ledgerRouter = router({
  preferences: router({
    get: protectedProcedure.query(({ ctx }) => getLedgerPreferencesForUser(ctx.user.id)),
    update: protectedProcedure
      .input(z.object({ preferredCurrency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional(), warrantyReminderDays: z.number().int().min(1).max(365).optional() }))
      .mutation(async ({ ctx, input }) => {
        if (!input.preferredCurrency && !input.warrantyReminderDays) throw badRequest("請至少更新一項帳本偏好設定。");
        await updateLedgerPreferencesForUser(ctx.user.id, input);
        return { success: true };
      }),
  }),
  categories: router({
    list: protectedProcedure.query(({ ctx }) => getCategoriesForUser(ctx.user.id)),
    create: protectedProcedure
      .input(z.object({ name: z.string().trim().min(1).max(50), sortOrder: z.number().int().min(0).max(999).optional() }))
      .mutation(async ({ ctx, input }) => ({ id: await createCategoryForUser(ctx.user.id, input) })),
    update: protectedProcedure
      .input(z.object({ id: itemIdSchema, name: z.string().trim().min(1).max(50), sortOrder: z.number().int().min(0).max(999).optional() }))
      .mutation(async ({ ctx, input }) => {
        await updateCategoryForUser(ctx.user.id, input.id, { name: input.name, sortOrder: input.sortOrder });
        return { success: true };
      }),
    delete: protectedProcedure.input(z.object({ id: itemIdSchema })).mutation(async ({ ctx, input }) => {
      await deleteCategoryForUser(ctx.user.id, input.id);
      return { success: true };
    }),
  }),
  items: router({
    analyzePhoto: protectedProcedure
      .input(z.object({ image: imageSchema }))
      .mutation(async ({ ctx, input }) => {
        const image = validateImageForAnalysis(input.image);
        const categories = await getCategoriesForUser(ctx.user.id);
        return analyzeItemPhoto({
          dataUrl: image.dataUrl,
          categoryNames: categories.map(category => category.name),
        });
      }),
  analyzeReceipt: protectedProcedure
      .input(z.object({ image: imageSchema, saveHistory: z.boolean().default(false) }))
      .mutation(async ({ ctx, input }) => {
        const image = validateImageForAnalysis(input.image);
        const suggestion = await analyzeReceipt({ dataUrl: image.dataUrl });
        const historyId = input.saveHistory
          ? await createReceiptAnalysisHistoryForUser(ctx.user.id, suggestion, { source: "capture" })
          : null;
        return { ...suggestion, historyId };
      }),
    createFromReceipt: protectedProcedure
      .input(z.object({ items: z.array(itemValuesSchema).min(1).max(20), receipt: imageSchema, itemPhoto: imageSchema, saveReceipt: z.boolean().default(false), receiptAnalysisId: itemIdSchema.optional() }))
      .mutation(async ({ ctx, input }) => {
        if (input.saveReceipt && !input.receipt) throw badRequest("若要私密保存收據，請先拍攝或選擇一張收據。");
        for (const item of input.items) await assertAccessibleCategory(ctx.user.id, item.categoryId);
        const receipt = input.saveReceipt ? await uploadReceiptProof(ctx.user.id, input.receipt) : undefined;
        const rows = input.items.map(toInsertItem);
        // A single item photo belongs to the first selected item, never all split lines.
        if (input.itemPhoto) Object.assign(rows[0], await uploadImage(ctx.user.id, input.itemPhoto));
        const created = await createItemsFromReceiptForUser(
          ctx.user.id,
          rows,
          receipt,
          ...(input.receiptAnalysisId ? [input.receiptAnalysisId] : []),
        );
        return { created: created.ids.length, ids: created.ids, receiptSaved: Boolean(created.receiptDocumentId) };
      }),
    receipt: router({
      get: protectedProcedure.input(z.object({ itemId: itemIdSchema })).query(async ({ ctx, input }) => {
        const document = await getReceiptDocumentForItemForUser(ctx.user.id, input.itemId);
        if (!document) throw new TRPCError({ code: "NOT_FOUND", message: "找不到此物品的購買憑證。" });
        return { id: document.id, contentType: document.contentType, url: await storageGetSignedUrl(document.fileKey) };
      }),
      remove: protectedProcedure.input(z.object({ itemId: itemIdSchema })).mutation(async ({ ctx, input }) => {
        const removed = await removeReceiptDocumentFromItemForUser(ctx.user.id, input.itemId);
        if (!removed) throw new TRPCError({ code: "NOT_FOUND", message: "找不到此物品的購買憑證。" });
        return { success: true };
      }),
      history: protectedProcedure.input(z.object({ itemId: itemIdSchema })).query(({ ctx, input }) =>
        listReceiptAnalysisHistoryForItemForUser(ctx.user.id, input.itemId),
      ),
      reanalyze: protectedProcedure.input(z.object({ itemId: itemIdSchema })).mutation(async ({ ctx, input }) => {
        const document = await getReceiptDocumentForItemForUser(ctx.user.id, input.itemId);
        if (!document) throw new TRPCError({ code: "NOT_FOUND", message: "找不到可重新分析的私密購買憑證。" });
        const response = await fetch(await storageGetSignedUrl(document.fileKey));
        if (!response.ok) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "無法讀取私密購買憑證，請稍後再試。" });
        const buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.length === 0 || buffer.length > 5 * 1024 * 1024) throw badRequest("憑證影像大小不符合重新分析限制。");
        const suggestion = await analyzeReceipt({ dataUrl: `data:${document.contentType};base64,${buffer.toString("base64")}` });
        const historyId = await createReceiptAnalysisHistoryForUser(ctx.user.id, suggestion, { source: "saved_proof", receiptDocumentId: document.id });
        return { ...suggestion, historyId };
      }),
    }),
    receiptHistory: protectedProcedure.query(({ ctx }) => listRecentReceiptAnalysisHistoryForUser(ctx.user.id)),
    list: protectedProcedure.input(filtersSchema.optional()).query(async ({ ctx, input }) => {
      const records = await listItemsForUser(ctx.user.id, input ?? {});
      return Promise.all(
        records.map(async record => ({
          ...record.item,
          categoryName: record.categoryName,
          imageUrl: record.item.imageKey ? await storageGetSignedUrl(record.item.imageKey) : null,
        })),
      );
    }),
    stats: protectedProcedure.input(filtersSchema.optional()).query(({ ctx, input }) => getAssetStatsForUser(ctx.user.id, input ?? {})),
    dashboard: protectedProcedure.input(filtersSchema.optional()).query(async ({ ctx, input }) => {
      const filters = input ?? {};
      const [preferences, records, warrantyRecords] = await Promise.all([
        getLedgerPreferencesForUser(ctx.user.id),
        listItemsForUser(ctx.user.id, filters),
        getWarrantyItemsForUser(ctx.user.id),
      ]);
      const converted = await buildConvertedAssetSummary(records, preferences.preferredCurrency);
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const warranty = warrantyRecords.map(record => {
        const warrantyExpiryDate = record.item.warrantyExpiryDate!;
        const daysRemaining = Math.ceil((warrantyExpiryDate.getTime() - today.getTime()) / 86_400_000);
        return { id: record.item.id, name: record.item.name, categoryName: record.categoryName, warrantyExpiryDate, daysRemaining };
      });
      return {
        preferences,
        converted,
        warranty: {
          overdue: warranty.filter(item => item.daysRemaining < 0),
          upcoming: warranty.filter(item => item.daysRemaining >= 0 && item.daysRemaining <= preferences.warrantyReminderDays),
          covered: warranty.filter(item => item.daysRemaining > preferences.warrantyReminderDays),
        },
      };
    }),
    create: protectedProcedure
      .input(z.object({ values: itemValuesSchema, image: imageSchema, expectedOwnerId: itemIdSchema.optional() }))
      .mutation(async ({ ctx, input }) => {
        if (input.expectedOwnerId !== undefined && input.expectedOwnerId !== ctx.user.id) throw new TRPCError({ code: "FORBIDDEN", message: "此待同步物品不屬於目前帳戶。" });
        await assertAccessibleCategory(ctx.user.id, input.values.categoryId);
        const image = await uploadImage(ctx.user.id, input.image);
        const id = await createItemForUser(ctx.user.id, {
          ...input.values,
          purchaseAmount: String(input.values.purchaseAmount),
          purchaseDate: new Date(`${input.values.purchaseDate}T00:00:00`),
          warrantyExpiryDate: input.values.warrantyExpiryDate ? new Date(`${input.values.warrantyExpiryDate}T00:00:00`) : null,
          merchantName: input.values.merchantName || null,
          note: input.values.note || null,
          ...image,
        });
        return { id };
      }),
    update: protectedProcedure
      .input(z.object({ id: itemIdSchema, values: itemValuesSchema, image: imageSchema, removeImage: z.boolean().optional() }))
      .mutation(async ({ ctx, input }) => {
        const existing = await getItemForUser(ctx.user.id, input.id);
        if (!existing) throw new TRPCError({ code: "NOT_FOUND", message: "找不到此物品。" });
        await assertAccessibleCategory(ctx.user.id, input.values.categoryId);
        const imageUpdate = input.image ? await uploadImage(ctx.user.id, input.image) : input.removeImage ? { imageKey: null, imageUrl: null } : {};
        await updateItemForUser(ctx.user.id, input.id, {
          ...input.values,
          purchaseAmount: String(input.values.purchaseAmount),
          purchaseDate: new Date(`${input.values.purchaseDate}T00:00:00`),
          warrantyExpiryDate: input.values.warrantyExpiryDate ? new Date(`${input.values.warrantyExpiryDate}T00:00:00`) : null,
          merchantName: input.values.merchantName || null,
          note: input.values.note || null,
          ...imageUpdate,
        });
        return { success: true };
      }),
    delete: protectedProcedure.input(z.object({ ids: z.array(itemIdSchema).min(1).max(250) })).mutation(async ({ ctx, input }) => {
      const movedIds = await softDeleteItemsForUser(ctx.user.id, input.ids);
      return { success: true, movedIds };
    }),
    restore: protectedProcedure.input(z.object({ ids: z.array(itemIdSchema).min(1).max(250) })).mutation(async ({ ctx, input }) => {
      await restoreItemsForUser(ctx.user.id, input.ids);
      return { success: true };
    }),
    bulkUpdate: protectedProcedure
      .input(z.object({ ids: z.array(itemIdSchema).min(1).max(250), categoryId: itemIdSchema.optional(), status: statusSchema.optional() }))
      .mutation(async ({ ctx, input }) => {
        if (!input.categoryId && !input.status) throw badRequest("請至少選擇一項要更新的欄位。");
        if (input.categoryId) await assertAccessibleCategory(ctx.user.id, input.categoryId);
        await bulkUpdateItemsForUser(ctx.user.id, input.ids, {
          ...(input.categoryId ? { categoryId: input.categoryId } : {}),
          ...(input.status ? { status: input.status } : {}),
        });
        return { success: true };
      }),
    importRows: protectedProcedure
      .input(z.object({ rows: z.array(itemValuesSchema).min(1).max(250) }))
      .mutation(async ({ ctx, input }) => {
        for (const row of input.rows) await assertAccessibleCategory(ctx.user.id, row.categoryId);
        const ids: number[] = [];
        for (const row of input.rows) {
          ids.push(
            await createItemForUser(ctx.user.id, {
              ...row,
              purchaseAmount: String(row.purchaseAmount),
              purchaseDate: new Date(`${row.purchaseDate}T00:00:00`),
              warrantyExpiryDate: row.warrantyExpiryDate ? new Date(`${row.warrantyExpiryDate}T00:00:00`) : null,
              merchantName: row.merchantName || null,
              note: row.note || null,
              imageKey: null,
              imageUrl: null,
            }),
          );
        }
        return { imported: ids.length };
      }),
  }),
});
