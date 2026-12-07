import { z } from "zod";

// Mirrors scripts/github-vault/vault.py SCHEMA. Unsupported columns fail closed;
// validated documents are never projected into a lossy new/empty vault.
const integer = z.number().int().min(-2147483648).max(2147483647);
const id = integer.positive();
const text = (max?: number) =>
  max === undefined
    ? z.string()
    : z.string().refine(value => Array.from(value).length <= max);
const confidence = z.enum(["high", "medium", "low"]);
function calendarDay(value: string) {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);
  return (
    year >= 1 &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}
const day = z.string().refine(calendarDay);
const timestamp = z.string().refine(value => {
  const match =
    /^([0-9]{4}-[0-9]{2}-[0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.[0-9]{1,6})?(?:Z|([+-])([0-9]{2}):([0-9]{2}))?$/.exec(
      value
    );
  return (
    !!match &&
    calendarDay(match[1]) &&
    Number(match[2]) < 24 &&
    Number(match[3]) < 60 &&
    Number(match[4]) < 60 &&
    (match[5] === undefined || (Number(match[6]) < 24 && Number(match[7]) < 60))
  );
});
const decimal = z.string().regex(/^-?(?:0|[1-9][0-9]{0,9})\.[0-9]{2}$/);
const rate = z.string().regex(/^-?(?:0|[1-9][0-9]{0,9})\.[0-9]{8}$/);
const canonicalUuid =
  /^(?!00000000-0000-0000-0000-000000000000$)[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const uuid = z.string().regex(canonicalUuid);
const attachment = z.strictObject({
  path: z.string().refine(path => {
    const parts = path.split("/");
    return (
      parts.length >= 2 &&
      parts[0] === "attachments" &&
      parts
        .slice(1)
        .every(
          part =>
            /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(part) &&
            !["credentials", "secrets", "node_modules"].includes(
              part.toLowerCase()
            )
        ) &&
      /\.(?:jpg|jpeg|png|webp|gif|heic|heif|avif|tif|tiff|bmp|pdf)$/i.test(
        parts[parts.length - 1]
      )
    );
  }),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
const itemSchema = z.strictObject({
  id,
  userId: id,
  categoryId: id,
  name: text(100),
  merchantName: text(120).nullable(),
  purchaseAmount: decimal,
  currency: text(3),
  purchaseDate: day,
  warrantyExpiryDate: day.nullable(),
  status: z.enum(["owned", "sold", "gifted", "lost"]),
  note: text().nullable(),
  customFields: z.record(z.string(), z.string()).nullable(),
  imageKey: attachment.nullable(),
  imageUrl: z.null(),
  receiptDocumentId: id.nullable(),
  deletedAt: timestamp.nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
});
const documentSchema = z.strictObject({
  format: z.literal("valuable-items-ledger-vault"),
  version: z.literal(1),
  ledgerId: uuid,
  ownerId: id,
  tables: z.strictObject({
    users: z.array(
      z.strictObject({
        id,
        name: text().nullable(),
        email: text(320).nullable(),
        role: z.enum(["user", "admin"]),
        preferredCurrency: text(3),
        warrantyReminderDays: integer,
        createdAt: timestamp,
        updatedAt: timestamp,
        lastSignedIn: timestamp,
      })
    ),
    categories: z.array(
      z.strictObject({
        id,
        userId: id.nullable(),
        ownerKey: integer,
        name: text(50),
        isSystem: z.union([z.literal(0), z.literal(1)]),
        sortOrder: integer,
        createdAt: timestamp,
        updatedAt: timestamp,
      })
    ),
    receiptDocuments: z.array(
      z.strictObject({
        id,
        userId: id,
        fileKey: attachment,
        contentType: text(64),
        createdAt: timestamp,
      })
    ),
    receiptAnalysisHistory: z.array(
      z.strictObject({
        id,
        userId: id,
        receiptDocumentId: id.nullable(),
        source: z.enum(["capture", "saved_proof"]),
        merchantName: text(120).nullable(),
        purchaseAmount: decimal.nullable(),
        currency: text(3).nullable(),
        purchaseDate: day.nullable(),
        lineItems: z
          .array(
            z.strictObject({
              name: text(),
              quantity: z.number().finite(),
              purchaseAmount: z.number().finite().nullable(),
              fieldConfidence: z.strictObject({
                name: confidence,
                purchaseAmount: confidence,
              }),
              evidence: z.array(text()),
            })
          )
          .nullable(),
        fieldConfidence: z.strictObject({
          merchantName: confidence,
          purchaseAmount: confidence,
          currency: confidence,
          purchaseDate: confidence,
        }),
        confidence,
        evidence: z.array(text()),
        createdAt: timestamp,
      })
    ),
    items: z.array(itemSchema),
    exchangeRates: z.array(
      z.strictObject({
        id,
        baseCurrency: text(3),
        quoteCurrency: text(3),
        rate,
        rateDate: day,
        provider: text(64),
        fetchedAt: timestamp,
      })
    ),
    itemPhotos: z.array(
      z.strictObject({
        id,
        itemId: id,
        userId: id,
        imageKey: attachment,
        sortOrder: integer,
        createdAt: timestamp,
      })
    ),
  }),
});
export type GithubVaultDocument = z.infer<typeof documentSchema>;
export type GithubVaultItem = z.infer<typeof itemSchema>;
export type GithubVaultAttachment = z.infer<typeof attachment>;
export class GithubVaultSchemaError extends Error {
  constructor() {
    super("私密帳本未通過 v1 結構、關聯或安全驗證；未載入或覆寫任何帳本。");
    this.name = "GithubVaultSchemaError";
  }
}
const forbiddenKeys = new Set(
  "openid loginmethod password passwd pwd secret secrets token tokens accesstoken refreshtoken idtoken apikey privatekey clientsecret credentials credential authorization cookie cookies session sessionid databaseurl connectionstring githubtoken githubpat oauth jwt signingkey awssecretaccesskey awsaccesskeyid encryptionkey recoveryphrase seedphrase mnemonic __proto__ prototype constructor".split(
    " "
  )
);
const unsafeUrl =
  /(?:[a-z][a-z0-9+.-]*:\/\/|(?:https?|ftp|file|data|javascript|mailto|ssh|git):|\/\/)/i;
const unsafeSecret =
  /(?:\bgh[pousr]_[A-Za-z0-9_]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}|-----BEGIN (?:[A-Z ]*PRIVATE KEY|OPENSSH PRIVATE KEY)-----|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b|\b(?:sk_live_|sk_test_|sk-proj-)[A-Za-z0-9_-]{12,}|\bBearer\s+[A-Za-z0-9._~+/-]{12,}|\b(?:password|passwd|api[_ -]?key|access[_ -]?token|client[_ -]?secret)\s*[:=])/i;
function safetyScan(value: unknown) {
  const active = new WeakSet<object>();
  let nodes = 0;
  function visit(entry: unknown, depth: number) {
    if (++nodes > 100000 || depth > 64) throw new GithubVaultSchemaError();
    if (typeof entry === "string") {
      if (unsafeUrl.test(entry) || unsafeSecret.test(entry))
        throw new GithubVaultSchemaError();
    } else if (typeof entry === "number") {
      if (!Number.isFinite(entry)) throw new GithubVaultSchemaError();
    } else if (entry !== null && typeof entry === "object") {
      if (active.has(entry) || Object.getOwnPropertySymbols(entry).length)
        throw new GithubVaultSchemaError();
      const array = Array.isArray(entry);
      const proto = Object.getPrototypeOf(entry);
      if (
        proto !== (array ? Array.prototype : Object.prototype) &&
        !(proto === null && !array)
      )
        throw new GithubVaultSchemaError();
      active.add(entry);
      for (const key of Object.keys(entry)) {
        if (
          ["__proto__", "prototype", "constructor"].includes(key) ||
          forbiddenKeys.has(key.toLowerCase().replace(/[^a-z0-9]/g, ""))
        )
          throw new GithubVaultSchemaError();
        visit(key, depth + 1);
        const descriptor = Object.getOwnPropertyDescriptor(entry, key);
        if (!descriptor || !("value" in descriptor))
          throw new GithubVaultSchemaError();
        visit(descriptor.value, depth + 1);
      }
      active.delete(entry);
    } else if (entry !== null && typeof entry !== "boolean")
      throw new GithubVaultSchemaError();
  }
  visit(value, 0);
}

export interface VerifiedGithubVault {
  document: GithubVaultDocument;
  expected: Readonly<{ ledgerId: string; ledgerOwnerId: number }>;
}

function freezeSnapshot(value: unknown) {
  if (value !== null && typeof value === "object") {
    Object.values(value).forEach(freezeSnapshot);
    Object.freeze(value);
  }
}

// Only an independently imported fingerprint is public. The private identity is
// read from an isolated, immutable snapshot, never adopted from an unverified doc.
export async function verifyGithubVaultBinding(
  value: unknown,
  bindingHash: string
): Promise<VerifiedGithubVault> {
  try {
    if (!/^[a-f0-9]{64}$/.test(bindingHash) || !globalThis.crypto?.subtle)
      throw new GithubVaultSchemaError();
    // Reject accessors/hooks before cloning; no external reference may change
    // either the binding or any schema field across the WebCrypto await.
    safetyScan(value);
    const snapshot: unknown = structuredClone(value);
    freezeSnapshot(snapshot);
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot))
      throw new GithubVaultSchemaError();
    const { ledgerId, ownerId } = snapshot as Record<string, unknown>;
    if (
      typeof ledgerId !== "string" ||
      !canonicalUuid.test(ledgerId) ||
      typeof ownerId !== "number" ||
      !Number.isSafeInteger(ownerId) ||
      ownerId <= 0 ||
      ownerId > 2147483647
    )
      throw new GithubVaultSchemaError();
    const expected = Object.freeze({ ledgerId, ledgerOwnerId: ownerId });
    const digest = await globalThis.crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`ledger-binding-v1:${ledgerId}:${ownerId}`)
    );
    const actual = Array.from(new Uint8Array(digest), byte =>
      byte.toString(16).padStart(2, "0")
    ).join("");
    if (actual !== bindingHash) throw new GithubVaultSchemaError();
    // A matching binding is not a weaker replacement for the exact v1 schema.
    const document = validateGithubVault(snapshot, expected);
    return Object.freeze({ document, expected });
  } catch {
    throw new GithubVaultSchemaError();
  }
}

export function validateGithubVault(
  value: unknown,
  expected: { ledgerId: string; ledgerOwnerId: number }
): GithubVaultDocument {
  try {
    safetyScan(value);
    const parsed = documentSchema.safeParse(value);
    if (!parsed.success) throw new GithubVaultSchemaError();
    const doc = parsed.data;
    if (
      doc.ledgerId !== expected.ledgerId ||
      doc.ownerId !== expected.ledgerOwnerId
    )
      throw new GithubVaultSchemaError();
    const indexes: Record<string, Set<number>> = {};
    const attachmentHashes = new Map<string, string>();
    for (const [table, rows] of Object.entries(doc.tables)) {
      indexes[table] = new Set();
      for (const row of rows) {
        if (indexes[table].has(row.id)) throw new GithubVaultSchemaError();
        indexes[table].add(row.id);
        for (const key of ["imageKey", "fileKey"] as const) {
          const ref =
            key in row
              ? ((row as unknown as Record<string, unknown>)[
                  key
                ] as GithubVaultAttachment | null)
              : null;
          if (ref) {
            if (
              attachmentHashes.has(ref.path) &&
              attachmentHashes.get(ref.path) !== ref.sha256
            )
              throw new GithubVaultSchemaError();
            attachmentHashes.set(ref.path, ref.sha256);
          }
        }
      }
    }
    if (
      doc.tables.users.length > 1 ||
      doc.tables.users.some(row => row.id !== doc.ownerId)
    )
      throw new GithubVaultSchemaError();
    const categoryKeys = new Set<string>();
    for (const row of doc.tables.categories) {
      if (
        row.isSystem === 1
          ? row.userId !== null || row.ownerKey !== 0
          : row.userId !== doc.ownerId ||
            row.ownerKey !== doc.ownerId ||
            !indexes.users.has(row.userId)
      )
        throw new GithubVaultSchemaError();
      const key = `${row.ownerKey}\0${row.name}`;
      if (categoryKeys.has(key)) throw new GithubVaultSchemaError();
      categoryKeys.add(key);
    }
    for (const table of [
      "receiptDocuments",
      "receiptAnalysisHistory",
      "items",
      "itemPhotos",
    ] as const) {
      for (const row of doc.tables[table]) {
        if (row.userId !== doc.ownerId || !indexes.users.has(row.userId))
          throw new GithubVaultSchemaError();
        if (
          "receiptDocumentId" in row &&
          row.receiptDocumentId !== null &&
          !indexes.receiptDocuments.has(row.receiptDocumentId)
        )
          throw new GithubVaultSchemaError();
        if ("categoryId" in row && !indexes.categories.has(row.categoryId))
          throw new GithubVaultSchemaError();
        if ("itemId" in row && !indexes.items.has(row.itemId))
          throw new GithubVaultSchemaError();
      }
    }
    const rateKeys = new Set<string>();
    for (const row of doc.tables.exchangeRates) {
      const key = `${row.baseCurrency}\0${row.quoteCurrency}\0${row.rateDate}`;
      if (rateKeys.has(key)) throw new GithubVaultSchemaError();
      rateKeys.add(key);
    }
    // Return the original validated object. No column/order/null normalization.
    return value as GithubVaultDocument;
  } catch {
    throw new GithubVaultSchemaError();
  }
}

export interface GithubVaultItemDraft {
  name: string;
  categoryId: number;
  purchaseAmount: string;
  currency: string;
  purchaseDate: string;
}
export function changeGithubVaultItem(
  doc: GithubVaultDocument,
  expected: { ledgerId: string; ledgerOwnerId: number },
  action:
    | { type: "add"; draft: GithubVaultItemDraft }
    | { type: "edit"; id: number; draft: GithubVaultItemDraft }
    | { type: "delete" | "restore"; id: number },
  now = new Date().toISOString()
): GithubVaultDocument {
  validateGithubVault(doc, expected);
  let items: GithubVaultItem[];
  if (action.type === "add") {
    if (
      !doc.tables.users.some(row => row.id === doc.ownerId) ||
      !doc.tables.categories.length
    )
      throw new GithubVaultSchemaError();
    const nextId =
      doc.tables.items.reduce((max, row) => Math.max(max, row.id), 0) + 1;
    const item: GithubVaultItem = {
      id: nextId,
      userId: doc.ownerId,
      ...action.draft,
      merchantName: null,
      warrantyExpiryDate: null,
      status: "owned",
      note: null,
      customFields: null,
      imageKey: null,
      imageUrl: null,
      receiptDocumentId: null,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    items = [...doc.tables.items, item];
  } else {
    const found = doc.tables.items.find(row => row.id === action.id);
    if (
      !found ||
      (action.type === "restore"
        ? found.deletedAt === null
        : found.deletedAt !== null)
    )
      throw new GithubVaultSchemaError();
    items = doc.tables.items.map(row =>
      row.id !== action.id
        ? row
        : action.type === "edit"
          ? { ...row, ...action.draft, updatedAt: now }
          : {
              ...row,
              deletedAt: action.type === "delete" ? now : null,
              updatedAt: now,
            }
    );
  }
  return validateGithubVault(
    { ...doc, tables: { ...doc.tables, items } },
    expected
  );
}
