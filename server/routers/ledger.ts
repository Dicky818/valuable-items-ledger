import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  addItemPhotosForUser,
  bulkUpdateItemsForUser,
  createCategoryForUser,
  createItemForUser,
  deleteCategoryForUser,
  deleteItemPhotoForUser,
  getAccessibleCategory,
  getAssetStatsForUser,
  getCategoriesForUser,
  getItemForUser,
  getItemPhotosForUser,
  getLedgerPreferencesForUser,
  getWarrantyItemsForUser,
  listItemsForUser,
  restoreItemsForUser,
  softDeleteItemsForUser,
  updateCategoryForUser,
  updateLedgerPreferencesForUser,
  updateItemForUser,
} from "../db";
import { buildConvertedAssetSummary } from "../finance";
import { type InsertItem, itemStatusValues } from "../../drizzle/schema";
import { storageGetSignedUrl, storagePut } from "../storage";
import { protectedProcedure, router } from "../_core/trpc";

const statusSchema = z.enum(itemStatusValues);
const itemIdSchema = z.number().int().positive();
const purchaseDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "請使用 YYYY-MM-DD 日期格式")
  .refine(value => new Date(`${value}T00:00:00`).getTime() <= Date.now(), "購買日期不可晚於今天");
const itemValuesSchema = z.object({
  name: z.string().trim().min(1, "請輸入物品名稱").max(100, "名稱最多 100 字"),
  purchaseAmount: z.coerce.number().positive("購買金額必須大於 0").max(9999999999.99),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "請使用三位 ISO 幣別代碼").default("TWD"),
  purchaseDate: purchaseDateSchema,
  categoryId: itemIdSchema,
  status: statusSchema.default("owned"),
  warrantyExpiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "請使用 YYYY-MM-DD 日期格式").nullable().optional(),
  note: z.string().trim().max(4000, "備註最多 4,000 字").nullish(),
}).superRefine((values, ctx) => {
  if (values.warrantyExpiryDate && values.warrantyExpiryDate < values.purchaseDate) {
    ctx.addIssue({ code: "custom", path: ["warrantyExpiryDate"], message: "保固到期日不可早於購買日期。" });
  }
});
const imageUploadSchema = z
  .object({
    dataUrl: z.string().min(32).max(8_000_000),
    contentType: z.enum(["image/jpeg", "image/png", "image/webp"]),
  });
const imageSchema = imageUploadSchema.nullable().optional();
const imagesSchema = z.array(imageUploadSchema).min(1).max(8).optional();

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

async function uploadImages(userId: number, images: z.infer<typeof imagesSchema>) {
  if (!images?.length) return [];
  const uploaded = await Promise.all(images.map(image => uploadImage(userId, image)));
  return uploaded.flatMap(image => image.imageKey ? [image.imageKey] : []);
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
    detail: protectedProcedure.input(z.object({ id: itemIdSchema })).query(async ({ ctx, input }) => {
      const record = await getItemForUser(ctx.user.id, input.id);
      if (!record) throw new TRPCError({ code: "NOT_FOUND", message: "找不到此物品。" });
      const storedPhotos = await getItemPhotosForUser(ctx.user.id, input.id);
      const knownKeys = new Set(storedPhotos.map(photo => photo.imageKey));
      const allPhotos = [
        ...(record.item.imageKey && !knownKeys.has(record.item.imageKey) ? [{ id: 0, imageKey: record.item.imageKey, sortOrder: -1 }] : []),
        ...storedPhotos,
      ];
      return {
        ...record.item,
        categoryName: record.categoryName,
        photos: await Promise.all(allPhotos.map(async photo => ({ ...photo, imageUrl: await storageGetSignedUrl(photo.imageKey) }))),
      };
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
      .input(z.object({ values: itemValuesSchema, image: imageSchema, images: imagesSchema }))
      .mutation(async ({ ctx, input }) => {
        await assertAccessibleCategory(ctx.user.id, input.values.categoryId);
        const imageKeys = await uploadImages(ctx.user.id, input.images);
        const image = input.image && imageKeys.length === 0 ? await uploadImage(ctx.user.id, input.image) : { imageKey: imageKeys[0] ?? null, imageUrl: null };
        const id = await createItemForUser(ctx.user.id, {
          ...input.values,
          purchaseAmount: String(input.values.purchaseAmount),
          purchaseDate: new Date(`${input.values.purchaseDate}T00:00:00`),
          warrantyExpiryDate: input.values.warrantyExpiryDate ? new Date(`${input.values.warrantyExpiryDate}T00:00:00`) : null,
          note: input.values.note || null,
          ...image,
        });
        if (imageKeys.length) await addItemPhotosForUser(ctx.user.id, id, imageKeys);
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
          note: input.values.note || null,
          ...imageUpdate,
        });
        return { success: true };
      }),
    addPhotos: protectedProcedure
      .input(z.object({ id: itemIdSchema, images: z.array(imageUploadSchema).min(1).max(8) }))
      .mutation(async ({ ctx, input }) => {
        const existing = await getItemForUser(ctx.user.id, input.id);
        if (!existing) throw new TRPCError({ code: "NOT_FOUND", message: "找不到此物品。" });
        const imageKeys = await uploadImages(ctx.user.id, input.images);
        const photos = await addItemPhotosForUser(ctx.user.id, input.id, imageKeys);
        if (!existing.item.imageKey && imageKeys[0]) await updateItemForUser(ctx.user.id, input.id, { imageKey: imageKeys[0], imageUrl: null });
        return { added: imageKeys.length, photos };
      }),
    removePhoto: protectedProcedure
      .input(z.object({ itemId: itemIdSchema, photoId: itemIdSchema }))
      .mutation(async ({ ctx, input }) => {
        const existing = await getItemForUser(ctx.user.id, input.itemId);
        if (!existing) throw new TRPCError({ code: "NOT_FOUND", message: "找不到此物品。" });
        const currentPhotos = await getItemPhotosForUser(ctx.user.id, input.itemId);
        const target = currentPhotos.find(photo => photo.id === input.photoId);
        if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "找不到此照片。" });
        await deleteItemPhotoForUser(ctx.user.id, input.itemId, input.photoId);
        if (target.imageKey === existing.item.imageKey) {
          const remaining = await getItemPhotosForUser(ctx.user.id, input.itemId);
          await updateItemForUser(ctx.user.id, input.itemId, { imageKey: remaining[0]?.imageKey ?? null, imageUrl: null });
        }
        return { success: true };
      }),
    delete: protectedProcedure.input(z.object({ ids: z.array(itemIdSchema).min(1).max(250) })).mutation(async ({ ctx, input }) => {
      await softDeleteItemsForUser(ctx.user.id, input.ids);
      return { success: true };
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
