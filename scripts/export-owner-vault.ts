#!/usr/bin/env -S npx tsx
/**
 * One-shot OFFLINE-OUTPUT exporter. Never imports server/db, never uploads.
 * No dotenv / DATABASE_URL fallback. Operator must independently verify the
 * production deployment, DB fingerprint/server UUID, and their production user id.
 * All diagnostics are fixed codes: never print source rows, URLs or exceptions.
 * Required commands/examples and verification-file contract: --help.
 */
import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath } from "node:fs/promises";
import { request } from "node:https";
import { isIP } from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const PROJECT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
const VALIDATOR = path.join(PROJECT, "scripts/github-vault/vault.py");
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 512 * 1024 * 1024;
const MAX_ROWS = 100_000;
const MAX_JSON_BYTES = 16 * 1024 * 1024;
const PAGE = 500;
export const TABLES = [
  "users",
  "categories",
  "receiptDocuments",
  "receiptAnalysisHistory",
  "items",
  "exchangeRates",
  "itemPhotos",
] as const;
type Table = (typeof TABLES)[number];
export type Row = Record<string, unknown>;
export type Snapshot = Record<Table, Row[]>;
export type Counts = Record<string, number>;
export type AttachmentRef = { path: string; sha256: string };
export type Vault = {
  format: string;
  version: number;
  ledgerId: string;
  ownerId: number;
  tables: Snapshot;
};
export interface ReadonlyDb {
  query(sql: string, values: readonly unknown[]): Promise<Row[]>;
}
export interface DownloadResponse {
  status: number;
  headers: Record<string, string | undefined>;
  body: AsyncIterable<Uint8Array>;
}
export interface ExportDependencies {
  db: ReadonlyDb;
  sign: (key: string) => Promise<string>;
  download: (url: string) => Promise<DownloadResponse>;
  validate: (document: Vault, directory?: string) => Promise<void>;
}
export interface ExportOptions {
  mode: "dry-run" | "apply";
  ownerOpenId: string;
  expectedOwnerId: number;
  ledgerId: string;
  attachmentHosts: string[];
  out?: string;
  reviewedCounts?: Counts;
  projectRoot?: string;
  forbiddenStrings?: string[];
}
export class ExportFailure extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ExportFailure";
  }
}
function requireSafe(ok: unknown, code: string): asserts ok {
  if (!ok) throw new ExportFailure(code);
}
const sha256 = (bytes: string | Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
const positiveId = (id: unknown): id is number =>
  typeof id === "number" && Number.isInteger(id) && id > 0 && id <= 2147483647;
function uuid(value: string) {
  requireSafe(
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value) &&
      !/^0{8}(?:-0{4}){3}-0{12}$/.test(value),
    "INVALID_LEDGER_ID"
  );
}

const DEFINITIONS: Record<Table, { table: string; columns: string[] }> = {
  users: {
    table: "users",
    columns: [
      "id",
      "name",
      "email",
      "role",
      "preferredCurrency",
      "warrantyReminderDays",
      "createdAt",
      "updatedAt",
      "lastSignedIn",
      "openId",
      "loginMethod",
    ],
  },
  categories: {
    table: "categories",
    columns: [
      "id",
      "userId",
      "ownerKey",
      "name",
      "isSystem",
      "sortOrder",
      "createdAt",
      "updatedAt",
    ],
  },
  receiptDocuments: {
    table: "receipt_documents",
    columns: ["id", "userId", "fileKey", "contentType", "createdAt"],
  },
  receiptAnalysisHistory: {
    table: "receipt_analysis_history",
    columns: [
      "id",
      "userId",
      "receiptDocumentId",
      "source",
      "merchantName",
      "purchaseAmount",
      "currency",
      "purchaseDate",
      "lineItems",
      "fieldConfidence",
      "confidence",
      "evidence",
      "createdAt",
    ],
  },
  items: {
    table: "items",
    columns: [
      "id",
      "userId",
      "categoryId",
      "name",
      "merchantName",
      "purchaseAmount",
      "currency",
      "purchaseDate",
      "warrantyExpiryDate",
      "status",
      "note",
      "customFields",
      "imageKey",
      "imageUrl",
      "receiptDocumentId",
      "deletedAt",
      "createdAt",
      "updatedAt",
    ],
  },
  exchangeRates: {
    table: "exchange_rates",
    columns: [
      "id",
      "baseCurrency",
      "quoteCurrency",
      "rate",
      "rateDate",
      "provider",
      "fetchedAt",
    ],
  },
  itemPhotos: {
    table: "item_photos",
    columns: ["id", "itemId", "userId", "imageKey", "sortOrder", "createdAt"],
  },
};

/** Check every application table/column; never quietly omit a future table. */
export async function checkSchemaCoverage(db: ReadonlyDb): Promise<void> {
  const rows = await db.query(
    "SELECT TABLE_NAME AS tableName, TABLE_TYPE AS tableType, ENGINE AS engine FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME LIMIT 100",
    []
  );
  requireSafe(rows.length < 100, "SCHEMA_COVERAGE_LIMIT");
  const known = new Set(Object.values(DEFINITIONS).map(d => d.table));
  const appRows = rows.filter(r => r.tableName !== "__drizzle_migrations"); // migration metadata is not ledger data
  requireSafe(
    appRows.length === known.size &&
      appRows.every(
        r => typeof r.tableName === "string" && known.has(r.tableName)
      ),
    "UNSUPPORTED_TABLE_COVERAGE"
  );
  requireSafe(
    appRows.every(r => r.tableType === "BASE TABLE" && r.engine === "InnoDB"),
    "NONTRANSACTIONAL_LEDGER_TABLE"
  );
  for (const def of Object.values(DEFINITIONS)) {
    const columns = await db.query(
      "SELECT COLUMN_NAME AS columnName FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION LIMIT 100",
      [def.table]
    );
    requireSafe(
      columns.length === def.columns.length &&
        columns.every(r => def.columns.includes(String(r.columnName))),
      "UNSUPPORTED_COLUMN_COVERAGE"
    );
  }
}

/** Caller supplies an already-started consistent READ ONLY transaction. */
export async function readOwnerSnapshot(
  db: ReadonlyDb,
  ownerOpenId: string,
  expectedOwnerId: number
): Promise<Snapshot> {
  requireSafe(
    positiveId(expectedOwnerId) &&
      ownerOpenId.length > 0 &&
      ownerOpenId.length <= 64,
    "INVALID_OWNER_CONFIRMATION"
  );
  const byOpenId = await db.query(
    "SELECT id FROM users WHERE openId = ? LIMIT 2",
    [ownerOpenId]
  );
  requireSafe(
    byOpenId.length === 1 && byOpenId[0].id === expectedOwnerId,
    "PRODUCTION_OWNER_ID_MISMATCH"
  );
  // Independent reverse relation: no trusting an id inferred from the current DB.
  const byId = await db.query(
    "SELECT id FROM users WHERE id = ? AND openId = ? LIMIT 2",
    [expectedOwnerId, ownerOpenId]
  );
  requireSafe(
    byId.length === 1 && byId[0].id === expectedOwnerId,
    "REVERSE_OWNER_ID_MISMATCH"
  );
  const result = Object.fromEntries(
    TABLES.map(t => [t, []])
  ) as unknown as Snapshot;
  let total = 0;
  for (const table of TABLES) {
    const def = DEFINITIONS[table];
    let columns = def.columns
      .filter(c => !["openId", "loginMethod", "email", "imageUrl"].includes(c))
      .map(c => `\`${c}\``)
      .join(", ");
    // Never retrieve a historical URL. Only detect whether URL-only evidence exists.
    if (table === "items")
      columns +=
        ", CASE WHEN imageUrl IS NOT NULL AND imageUrl <> '' THEN 1 ELSE 0 END AS legacyImageUrlPresent";
    const where =
      table === "users"
        ? "id = ?"
        : table === "categories"
          ? "(userId = ? OR (isSystem = 1 AND userId IS NULL AND ownerKey = 0))"
          : table === "exchangeRates"
            ? "1 = 1"
            : "userId = ?";
    let lastId = 0;
    while (true) {
      const params =
        table === "exchangeRates"
          ? [lastId, PAGE]
          : [expectedOwnerId, lastId, PAGE];
      const batch = await db.query(
        `SELECT ${columns} FROM \`${def.table}\` WHERE ${where} AND id > ? ORDER BY id ASC LIMIT ?`,
        params
      );
      requireSafe(batch.length <= PAGE, "INVALID_QUERY_PAGE");
      for (const row of batch) {
        requireSafe(positiveId(row.id) && row.id > lastId, "INVALID_ROW_ORDER");
        lastId = row.id;
        if (table === "users") row.email = null; // explicit no-email output policy, never queried
        if (table === "items") {
          requireSafe(
            !row.legacyImageUrlPresent ||
              (typeof row.imageKey === "string" && row.imageKey.length > 0),
            "LEGACY_ATTACHMENT_WITHOUT_SAFE_KEY"
          );
          delete row.legacyImageUrlPresent;
          row.imageUrl = null;
        }
        for (const [field, value] of Object.entries(row)) {
          if (
            [
              "lineItems",
              "fieldConfidence",
              "evidence",
              "customFields",
            ].includes(field) &&
            typeof value === "string"
          ) {
            try {
              row[field] = JSON.parse(value);
            } catch {
              throw new ExportFailure("INVALID_SOURCE_JSON");
            }
          } else if (
            typeof value === "string" &&
            [
              "createdAt",
              "updatedAt",
              "lastSignedIn",
              "deletedAt",
              "fetchedAt",
            ].includes(field)
          ) {
            row[field] = value.replace(" ", "T"); // dateStrings=true; do NOT invent a timezone
          }
        }
        result[table].push(row);
        total++;
        requireSafe(total <= MAX_ROWS, "ROW_LIMIT_NO_PARTIAL_EXPORT");
      }
      if (batch.length < PAGE) break;
    }
  }
  requireSafe(
    result.users.length === 1 && result.users[0].id === expectedOwnerId,
    "OWNER_PROFILE_MISSING"
  );
  return result;
}

type Plan = { key: string; contentType: string; extension: string };
const MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  pdf: "application/pdf",
};
/** Owner namespace is checked BEFORE calling storageGetSignedUrl, one key at a time. */
export function safeAttachmentKey(
  key: unknown,
  ownerId: number,
  kind: "photo" | "receipt",
  recordedType?: unknown
): Plan {
  requireSafe(
    typeof key === "string" && key.length <= 300,
    "MISSING_ATTACHMENT_KEY"
  );
  const match = new RegExp(
    `^ledger/${ownerId}/(?:(receipts|photos)/)?([A-Za-z0-9][A-Za-z0-9_-]{0,199})\\.(jpg|jpeg|png|webp|pdf)$`
  ).exec(key);
  requireSafe(
    match &&
      (kind !== "receipt" || match[1] === "receipts") &&
      (kind !== "photo" || (match[1] !== "receipts" && match[3] !== "pdf")),
    "UNSAFE_OWNER_ATTACHMENT_NAMESPACE"
  );
  const extension = match[3];
  const contentType = MIME[extension];
  requireSafe(
    recordedType === undefined || recordedType === contentType,
    "ATTACHMENT_METADATA_TYPE_MISMATCH"
  );
  return {
    key,
    contentType,
    extension: extension === "jpeg" ? "jpg" : extension,
  };
}
function planAttachments(snapshot: Snapshot, ownerId: number): Plan[] {
  const plans = new Map<string, Plan>();
  const add = (plan: Plan) => {
    const previous = plans.get(plan.key);
    requireSafe(
      !previous || previous.contentType === plan.contentType,
      "CONFLICTING_ATTACHMENT_METADATA"
    );
    plans.set(plan.key, plan);
  };
  for (const item of snapshot.items)
    if (item.imageKey !== null)
      add(safeAttachmentKey(item.imageKey, ownerId, "photo"));
  for (const photo of snapshot.itemPhotos)
    add(safeAttachmentKey(photo.imageKey, ownerId, "photo"));
  for (const receipt of snapshot.receiptDocuments)
    add(
      safeAttachmentKey(
        receipt.fileKey,
        ownerId,
        "receipt",
        receipt.contentType
      )
    );
  return [...plans.values()];
}
function assertNoOwnerLeak(
  value: unknown,
  ownerOpenId: string,
  forbiddenStrings: readonly string[] = [],
  depth = 0
): void {
  requireSafe(depth <= 64, "DATA_SAFETY_DEPTH_LIMIT");
  if (typeof value === "string") {
    requireSafe(
      !value.includes(ownerOpenId) &&
        !/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?\.[A-Z]{2,}/i.test(
          value
        ),
      "PRIVATE_IDENTITY_IN_BUSINESS_TEXT"
    );
    requireSafe(
      !forbiddenStrings.some(s => s.length > 0 && value.includes(s)),
      "KNOWN_SECRET_IN_BUSINESS_TEXT"
    );
  } else if (Array.isArray(value))
    value.forEach(v =>
      assertNoOwnerLeak(v, ownerOpenId, forbiddenStrings, depth + 1)
    );
  else if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) {
      assertNoOwnerLeak(k, ownerOpenId, forbiddenStrings, depth + 1);
      assertNoOwnerLeak(v, ownerOpenId, forbiddenStrings, depth + 1);
    }
}
export function toVault(
  snapshot: Snapshot,
  ownerId: number,
  ledgerId: string,
  refs: ReadonlyMap<string, AttachmentRef>
): Vault {
  const tables = structuredClone(snapshot);
  for (const table of ["items", "itemPhotos", "receiptDocuments"] as const) {
    const field = table === "receiptDocuments" ? "fileKey" : "imageKey";
    for (const row of tables[table])
      if (row[field] !== null) {
        requireSafe(
          typeof row[field] === "string" && refs.has(row[field]),
          "ATTACHMENT_REFERENCE_MISSING"
        );
        row[field] = refs.get(row[field]);
      }
  }
  return {
    format: "valuable-items-ledger-vault",
    version: 1,
    ledgerId,
    ownerId,
    tables,
  };
}
export function countSnapshot(
  snapshot: Snapshot,
  plans: readonly Plan[]
): Counts {
  return {
    ...Object.fromEntries(TABLES.map(t => [t, snapshot[t].length])),
    recycledItems: snapshot.items.filter(r => r.deletedAt !== null).length,
    attachments: plans.length,
  };
}
function sameCounts(a: Counts | undefined, b: Counts): boolean {
  return (
    !!a &&
    Object.keys(a).length === Object.keys(b).length &&
    Object.entries(b).every(([k, v]) => a[k] === v)
  );
}

function publicHost(host: string): boolean {
  return (
    /^[a-z0-9.-]+$/.test(host) &&
    host.includes(".") &&
    !isIP(host) &&
    !host.endsWith(".") &&
    !/(^|\.)(localhost|local|internal|test|invalid)$/.test(host)
  );
}
export function safeDownloadUrl(raw: string, hosts: readonly string[]): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ExportFailure("UNSAFE_SIGNED_URL");
  }
  requireSafe(
    url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.hash &&
      (!url.port || url.port === "443") &&
      publicHost(url.hostname) &&
      hosts.includes(url.hostname),
    "UNSAFE_SIGNED_URL"
  );
  return url;
}
export function matchesMagic(bytes: Uint8Array, contentType: string): boolean {
  const b = Buffer.from(bytes);
  if (contentType === "image/png")
    return (
      b.length >= 8 &&
      b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    );
  if (contentType === "image/jpeg")
    return (
      b.length >= 4 &&
      b[0] === 255 &&
      b[1] === 216 &&
      b[2] === 255 &&
      b[b.length - 2] === 255 &&
      b[b.length - 1] === 217
    );
  if (contentType === "image/webp")
    return (
      b.length >= 12 &&
      b.toString("ascii", 0, 4) === "RIFF" &&
      b.toString("ascii", 8, 12) === "WEBP" &&
      b.readUInt32LE(4) + 8 === b.length
    );
  if (contentType === "application/pdf")
    return (
      b.length >= 12 &&
      b.toString("ascii", 0, 5) === "%PDF-" &&
      /%%EOF\s*$/.test(b.subarray(-1024).toString("ascii"))
    );
  return false;
}
export async function readBoundedAttachment(
  response: DownloadResponse,
  contentType: string
): Promise<Buffer> {
  requireSafe(response.status === 200, "ATTACHMENT_UNAVAILABLE_OR_REDIRECT");
  requireSafe(
    response.headers["content-type"]?.split(";")[0].trim().toLowerCase() ===
      contentType,
    "ATTACHMENT_RESPONSE_TYPE_MISMATCH"
  );
  requireSafe(
    !response.headers["content-encoding"] ||
      response.headers["content-encoding"] === "identity",
    "ATTACHMENT_ENCODING_FORBIDDEN"
  );
  const length = response.headers["content-length"];
  if (length !== undefined)
    requireSafe(
      /^\d+$/.test(length) &&
        Number(length) > 0 &&
        Number(length) <= MAX_FILE_BYTES,
      "ATTACHMENT_SIZE_LIMIT"
    );
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    requireSafe(size <= MAX_FILE_BYTES, "ATTACHMENT_SIZE_LIMIT");
    chunks.push(Buffer.from(chunk));
  }
  requireSafe(
    size > 0 && (length === undefined || size === Number(length)),
    "ATTACHMENT_TRUNCATED_OR_EMPTY"
  );
  const bytes = Buffer.concat(chunks, size);
  requireSafe(matchesMagic(bytes, contentType), "ATTACHMENT_MAGIC_MISMATCH");
  return bytes;
}

/** Reject all symlink components, including an outside-tree alias into the project. */
export async function rejectSymlinks(target: string): Promise<void> {
  let current = path.parse(target).root;
  for (const component of target
    .slice(current.length)
    .split(path.sep)
    .filter(Boolean)) {
    current = path.join(current, component);
    const stat = await lstat(current);
    requireSafe(!stat.isSymbolicLink(), "SYMLINK_PATH_FORBIDDEN");
  }
}
function within(root: string, candidate: string) {
  const rel = path.relative(root, candidate);
  return (
    rel === "" ||
    (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel))
  );
}
export async function createPrivateOutput(
  out: string,
  projectRoot = PROJECT
): Promise<string> {
  requireSafe(
    path.isAbsolute(out) && path.resolve(out) === out,
    "OUTPUT_MUST_BE_ABSOLUTE_NORMALIZED"
  );
  const parent = path.dirname(out);
  await rejectSymlinks(parent);
  const parentReal = await realpath(parent);
  const projectReal = await realpath(projectRoot);
  const resolved = path.join(parentReal, path.basename(out));
  requireSafe(
    !within(projectReal, resolved),
    "OUTPUT_INSIDE_PROJECT_FORBIDDEN"
  );
  requireSafe(
    !within(resolved, projectReal),
    "OUTPUT_PROJECT_ANCESTOR_FORBIDDEN"
  );
  try {
    await lstat(resolved);
    throw new ExportFailure("OUTPUT_ALREADY_EXISTS");
  } catch (error) {
    if (
      !(
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "ENOENT"
      )
    )
      throw error;
  }
  await mkdir(resolved, { mode: 0o700, recursive: false }); // exclusive, no preexisting even empty directory
  const st = await lstat(resolved);
  requireSafe(
    st.isDirectory() && !st.isSymbolicLink() && (st.mode & 0o777) === 0o700,
    "OUTPUT_NOT_PRIVATE"
  );
  await mkdir(path.join(resolved, "attachments"), { mode: 0o700 });
  return resolved;
}
async function writeExclusive(file: string, bytes: Uint8Array): Promise<void> {
  await rejectSymlinks(path.dirname(file));
  const handle = await open(
    file,
    constants.O_CREAT |
      constants.O_EXCL |
      constants.O_WRONLY |
      constants.O_NOFOLLOW,
    0o600
  );
  try {
    await handle.writeFile(bytes);
    await handle.sync();
    requireSafe(
      (await handle.stat()).mode % 512 === 0o600,
      "OUTPUT_FILE_NOT_PRIVATE"
    );
  } finally {
    await handle.close();
  }
}
async function verifyLocalHash(file: string, hash: string): Promise<void> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    requireSafe(
      stat.isFile() &&
        stat.size > 0 &&
        stat.size <= MAX_FILE_BYTES &&
        stat.nlink === 1,
      "UNSAFE_LOCAL_ATTACHMENT"
    );
    requireSafe(
      sha256(await handle.readFile()) === hash,
      "LOCAL_ATTACHMENT_HASH_MISMATCH"
    );
  } finally {
    await handle.close();
  }
}

export async function runExport(
  deps: ExportDependencies,
  options: ExportOptions
): Promise<Counts> {
  uuid(options.ledgerId);
  requireSafe(
    options.attachmentHosts.length > 0 &&
      options.attachmentHosts.every(publicHost),
    "UNVERIFIED_ATTACHMENT_HOSTS"
  );
  const snapshot = await readOwnerSnapshot(
    deps.db,
    options.ownerOpenId,
    options.expectedOwnerId
  );
  const plans = planAttachments(snapshot, options.expectedOwnerId);
  const counts = countSnapshot(snapshot, plans);
  // Placeholder refs ONLY for offline structural preflight, never written or called complete.
  const placeholders = new Map(
    plans.map(p => [
      p.key,
      {
        path: `attachments/${"0".repeat(64)}.${p.extension}`,
        sha256: "0".repeat(64),
      },
    ])
  );
  const preliminary = toVault(
    snapshot,
    options.expectedOwnerId,
    options.ledgerId,
    placeholders
  );
  assertNoOwnerLeak(preliminary, options.ownerOpenId, options.forbiddenStrings);
  await deps.validate(preliminary);
  if (options.mode === "dry-run") {
    requireSafe(!options.out, "DRY_RUN_OUTPUT_FORBIDDEN");
    return counts;
  }
  requireSafe(
    options.mode === "apply" &&
      options.out &&
      sameCounts(options.reviewedCounts, counts),
    "REVIEWED_DRY_RUN_COUNTS_REQUIRED_OR_CHANGED"
  );
  const out = await createPrivateOutput(options.out, options.projectRoot);
  const refs = new Map<string, AttachmentRef>();
  const written = new Set<string>();
  let totalBytes = 0;
  for (const plan of plans) {
    const signed = await deps.sign(plan.key); // safe key already validated; never use historical imageUrl
    safeDownloadUrl(signed, options.attachmentHosts);
    const bytes = await readBoundedAttachment(
      await deps.download(signed),
      plan.contentType
    );
    requireSafe(
      ![options.ownerOpenId, ...(options.forbiddenStrings ?? [])].some(
        s => s.length > 0 && bytes.includes(Buffer.from(s))
      ),
      "KNOWN_SECRET_IN_ATTACHMENT_BYTES"
    );
    totalBytes += bytes.length;
    requireSafe(totalBytes <= MAX_TOTAL_BYTES, "TOTAL_ATTACHMENT_SIZE_LIMIT");
    const hash = sha256(bytes);
    const ref = { path: `attachments/${hash}.${plan.extension}`, sha256: hash };
    const file = path.join(out, ref.path);
    if (!written.has(ref.path)) {
      await writeExclusive(file, bytes);
      written.add(ref.path);
    }
    await verifyLocalHash(file, hash);
    refs.set(plan.key, ref);
  }
  const document = toVault(
    snapshot,
    options.expectedOwnerId,
    options.ledgerId,
    refs
  );
  assertNoOwnerLeak(document, options.ownerOpenId, options.forbiddenStrings);
  await deps.validate(document);
  const json = Buffer.from(JSON.stringify(document, null, 2) + "\n");
  requireSafe(json.length <= MAX_JSON_BYTES, "LEDGER_JSON_SIZE_LIMIT");
  await writeExclusive(path.join(out, "ledger.json"), json);
  await deps.validate(document, out); // authoritative vault.py + real attachment hashes, no success before this
  return counts;
}

/** Invoke the other agent's authoritative validator; discard all arbitrary diagnostics. */
export async function validateWithVault(
  document: Vault,
  directory?: string
): Promise<void> {
  const args = directory
    ? [
        "-B",
        VALIDATOR,
        "validate",
        directory,
        "--owner-id",
        String(document.ownerId),
        "--ledger-id",
        document.ledgerId,
        "--check-attachments",
      ]
    : [
        "-B",
        "-c",
        "import importlib.util,json,sys; s=importlib.util.spec_from_file_location('ledger_vault',sys.argv[1]); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); m.validate(json.load(sys.stdin),int(sys.argv[2]),sys.argv[3])",
        VALIDATOR,
        String(document.ownerId),
        document.ledgerId,
      ];
  const input = directory ? undefined : JSON.stringify(document);
  requireSafe(
    !input || Buffer.byteLength(input) <= MAX_JSON_BYTES,
    "LEDGER_JSON_SIZE_LIMIT"
  );
  await new Promise<void>((resolve, reject) => {
    const child = spawn("python3", args, {
      stdio: ["pipe", "ignore", "ignore"],
    });
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ok ? resolve() : reject(new ExportFailure("VAULT_VALIDATION_FAILED"));
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(false);
    }, 60_000);
    child.on("error", () => finish(false));
    child.on("close", code => finish(code === 0));
    child.stdin.on("error", () => finish(false));
    child.stdin.end(input);
  });
}

function publicIPv4(address: string): boolean {
  if (isIP(address) !== 4) return false;
  const [a, b, c] = address.split(".").map(Number);
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}
/** DNS checked and IPv4 pinned to avoid rebinding; no redirects or insecure TLS. */
async function productionDownload(
  raw: string,
  hosts: string[]
): Promise<DownloadResponse> {
  const url = safeDownloadUrl(raw, hosts);
  const addresses = await lookup(url.hostname, { all: true, family: 4 });
  requireSafe(
    addresses.length > 0 && addresses.every(a => publicIPv4(a.address)),
    "NONPUBLIC_ATTACHMENT_ADDRESS"
  );
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: "GET",
        headers: { "Accept-Encoding": "identity" },
        rejectUnauthorized: true,
        lookup: (_hostname, opts, callback) => {
          if (opts.all)
            callback(null, [{ address: addresses[0].address, family: 4 }]);
          else callback(null, addresses[0].address, 4);
        },
      },
      response => {
        const headers: Record<string, string | undefined> = {};
        for (const [key, value] of Object.entries(response.headers))
          headers[key] = Array.isArray(value) ? value.join(",") : value;
        resolve({ status: response.statusCode ?? 0, headers, body: response });
        response.once("close", () => clearTimeout(deadline));
      }
    );
    const deadline = setTimeout(
      () => req.destroy(new ExportFailure("ATTACHMENT_TIMEOUT")),
      60_000
    );
    req.setTimeout(30_000, () =>
      req.destroy(new ExportFailure("ATTACHMENT_TIMEOUT"))
    );
    req.on("error", () => {
      clearTimeout(deadline);
      reject(new ExportFailure("ATTACHMENT_DOWNLOAD_FAILED"));
    });
    req.end();
  });
}

export interface Verification {
  productionSite: string;
  productionDeploymentId: string;
  ownerIdConfirmedOnProduction: true;
  databaseBindingIndependentlyConfirmed: true;
  expectedInternalUserId: number;
  expectedDatabaseHost: string;
  expectedDatabasePort: number;
  expectedDatabaseName: string;
  expectedDatabaseServerHostname: string;
  expectedDatabaseServerPort: number;
  expectedDatabaseServerUuid: string;
  expectedDatabaseUrlSha256: string;
  expectedForgeApiUrlSha256: string;
  attachmentHosts: string[];
}
/** Fence the existing storageGetSignedUrl fetch, no upload endpoint/redirects. */
export async function fencedStorageSign(
  key: string,
  forge: URL,
  storageGetSignedUrl: (key: string) => Promise<string>
): Promise<string> {
  const original = globalThis.fetch;
  const expected = new URL(
    "v1/storage/presign/get",
    forge.href.replace(/\/+$/, "") + "/"
  );
  globalThis.fetch = async (input, init) => {
    const target = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url
    );
    requireSafe(
      target.origin === expected.origin &&
        target.pathname === expected.pathname &&
        target.searchParams.get("path") === key &&
        [...target.searchParams.keys()].length === 1 &&
        !target.username &&
        !target.password &&
        !target.hash &&
        (!init?.method || init.method === "GET") &&
        !init?.body,
      "UNEXPECTED_STORAGE_REQUEST"
    );
    const response = await original(input, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    try {
      requireSafe(
        response.status === 200 &&
          response.headers
            .get("content-type")
            ?.split(";")[0]
            .trim()
            .toLowerCase() === "application/json" &&
          !!response.body,
        "INVALID_STORAGE_SIGNING_RESPONSE"
      );
      const reader = response.body.getReader();
      const chunks: Buffer[] = [];
      let size = 0;
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          size += chunk.value.byteLength;
          requireSafe(size <= 65536, "STORAGE_SIGNING_RESPONSE_SIZE_LIMIT");
          chunks.push(Buffer.from(chunk.value));
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      return new Response(Buffer.concat(chunks), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    } catch {
      await response.body?.cancel().catch(() => {});
      throw new ExportFailure("ATTACHMENT_SIGNING_FAILED");
    }
  };
  try {
    return await storageGetSignedUrl(key);
  } catch {
    throw new ExportFailure("ATTACHMENT_SIGNING_FAILED");
  } finally {
    globalThis.fetch = original;
  }
}
export function verifyConfiguration(
  config: Verification,
  env: NodeJS.ProcessEnv
): { url: URL; ownerOpenId: string; forge: URL } {
  requireSafe(
    env.NODE_ENV === "production" &&
      config.ownerIdConfirmedOnProduction === true &&
      config.databaseBindingIndependentlyConfirmed === true &&
      positiveId(config.expectedInternalUserId),
    "INDEPENDENT_PRODUCTION_CONFIRMATION_REQUIRED"
  );
  requireSafe(
    typeof config.productionDeploymentId === "string" &&
      config.productionDeploymentId.trim().length > 0,
    "PRODUCTION_DEPLOYMENT_CONFIRMATION_REQUIRED"
  );
  let site: URL;
  let url: URL;
  let forge: URL;
  try {
    site = new URL(config.productionSite);
    url = new URL(env.OWNER_VAULT_DATABASE_URL ?? "");
    forge = new URL(env.BUILT_IN_FORGE_API_URL ?? "");
  } catch {
    throw new ExportFailure("EXPLICIT_PRODUCTION_CONFIGURATION_REQUIRED");
  }
  requireSafe(
    site.protocol === "https:" &&
      publicHost(site.hostname) &&
      !site.username &&
      !site.password,
    "INVALID_CONFIRMED_PRODUCTION_SITE"
  );
  requireSafe(
    url.protocol === "mysql:" &&
      publicHost(url.hostname) &&
      !url.search &&
      !url.hash &&
      url.hostname === config.expectedDatabaseHost &&
      Number(url.port || 3306) === config.expectedDatabasePort &&
      decodeURIComponent(url.pathname.slice(1)) ===
        config.expectedDatabaseName &&
      /^[a-f0-9]{64}$/.test(config.expectedDatabaseUrlSha256) &&
      sha256(env.OWNER_VAULT_DATABASE_URL!) ===
        config.expectedDatabaseUrlSha256,
    "PRODUCTION_DATABASE_FINGERPRINT_MISMATCH"
  );
  requireSafe(
    typeof config.expectedDatabaseServerHostname === "string" &&
      /^[A-Za-z0-9._-]{1,255}$/.test(config.expectedDatabaseServerHostname) &&
      Number.isInteger(config.expectedDatabaseServerPort) &&
      config.expectedDatabaseServerPort > 0 &&
      config.expectedDatabaseServerPort <= 65535,
    "DATABASE_SERVER_BINDING_CONFIRMATION_REQUIRED"
  );
  requireSafe(
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(
      config.expectedDatabaseServerUuid
    ),
    "DATABASE_SERVER_UUID_CONFIRMATION_REQUIRED"
  );
  requireSafe(
    forge.protocol === "https:" &&
      publicHost(forge.hostname) &&
      !forge.username &&
      !forge.password &&
      !forge.search &&
      !forge.hash &&
      (!forge.port || forge.port === "443") &&
      /^[a-f0-9]{64}$/.test(config.expectedForgeApiUrlSha256) &&
      sha256(env.BUILT_IN_FORGE_API_URL!) ===
        config.expectedForgeApiUrlSha256 &&
      !!env.BUILT_IN_FORGE_API_KEY,
    "PRODUCTION_STORAGE_FINGERPRINT_MISMATCH"
  );
  requireSafe(
    Array.isArray(config.attachmentHosts) &&
      config.attachmentHosts.length > 0 &&
      config.attachmentHosts.every(publicHost),
    "UNVERIFIED_ATTACHMENT_HOSTS"
  );
  requireSafe(
    !!env.OWNER_OPEN_ID && env.OWNER_OPEN_ID.length <= 64,
    "OWNER_OPEN_ID_REQUIRED"
  );
  return { url, forge, ownerOpenId: env.OWNER_OPEN_ID };
}
export function verifyLiveDatabaseBinding(
  binding: Row[],
  config: Verification
): void {
  requireSafe(
    binding.length === 1 &&
      binding[0].databaseName === config.expectedDatabaseName &&
      binding[0].serverHostname === config.expectedDatabaseServerHostname &&
      Number(binding[0].serverPort) === config.expectedDatabaseServerPort &&
      String(binding[0].serverUuid).toLowerCase() ===
        config.expectedDatabaseServerUuid.toLowerCase(),
    "LIVE_PRODUCTION_DATABASE_BINDING_MISMATCH"
  );
}
async function readPrivateJson(file: string): Promise<unknown> {
  requireSafe(
    path.isAbsolute(file) &&
      !within(await realpath(PROJECT), path.resolve(file)),
    "PRIVATE_INPUT_OUTSIDE_PROJECT_REQUIRED"
  );
  await rejectSymlinks(file);
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    requireSafe(
      stat.isFile() &&
        stat.uid === process.getuid?.() &&
        (stat.mode & 0o777) === 0o600 &&
        stat.size <= 65536 &&
        stat.nlink === 1,
      "PRIVATE_INPUT_MUST_BE_0600_REGULAR_FILE"
    );
    return JSON.parse(await handle.readFile("utf8"));
  } finally {
    await handle.close();
  }
}
const HELP = `Read-only production owner vault exporter (no uploads, no dotenv).
Run from project root with NODE_ENV=production, OWNER_VAULT_DATABASE_URL,
OWNER_OPEN_ID, BUILT_IN_FORGE_API_URL, BUILT_IN_FORGE_API_KEY in a secure environment.
Optional OWNER_VAULT_MYSQL_CA_PEM supplies trusted CA; TLS verification always enabled.
Do not place secrets in command arguments or the repository.

1. umask 077
   pnpm exec tsx scripts/export-owner-vault.ts --dry-run --verification-file /private/verified-production.json --ledger-id <trusted-UUID> > /private/reviewed-counts.json
2. Review counts (ONLY types/counts), then:
   pnpm exec tsx scripts/export-owner-vault.ts --apply --verification-file /private/verified-production.json --ledger-id <same-trusted-UUID> --reviewed-counts-file /private/reviewed-counts.json --out /private/new-owner-vault

Verification file: new 0600 regular file OUTSIDE project, JSON object:
{
  "productionSite": "https://your-confirmed-production-site.example.com",
  "productionDeploymentId": "independently-confirmed-deployment-id",
  "ownerIdConfirmedOnProduction": true,
  "databaseBindingIndependentlyConfirmed": true,
  "expectedInternalUserId": <id confirmed by you on that production deployment>,
  "expectedDatabaseHost": "confirmed-production-db.example.com",
  "expectedDatabasePort": 3306,
  "expectedDatabaseName": "confirmed-production-db-name",
  "expectedDatabaseServerHostname": "<independently-confirmed @@hostname>",
  "expectedDatabaseServerPort": 3306,
  "expectedDatabaseServerUuid": "<independently-confirmed MySQL server UUID>",
  "expectedDatabaseUrlSha256": "<sha256 of exact OWNER_VAULT_DATABASE_URL, computed privately>",
  "expectedForgeApiUrlSha256": "<sha256 of exact production BUILT_IN_FORGE_API_URL>",
  "attachmentHosts": ["independently-confirmed-download-host.example.com"]
}
Never infer the expected ID from the DB being exported, nor use dev DATABASE_URL.
Site/deployment binding is an OPERATOR attestment; this CLI does not contact the site.
DB checks: exact connection fingerprint + TLS + DATABASE()/@@hostname/@@port/@@server_uuid;
owner checks: openId->expected ID AND expected ID+openId->same unique row.
All 7 ledger tables, recycled items, shared receipt FKs, all analysis history,
all system categories and global exchange-rate reference rows are included.
Auth fields excluded; email never queried and deliberately null in business profile.
URL-only legacy evidence, URI/secret/email in business text, unknown schema, missing
attachments, unsupported MIME, nonpublic hosts, failed hash/validator => FAIL, never success.
No MIME guessing: jpeg/png/webp photos; same + PDF receipts; max 5 MiB/file,
512 MiB total fetched bytes, 100000 rows, 16 MiB JSON. IPv4 download hosts only.
Output path must not exist, outside project, no symlinks; directories 0700/files 0600.
On failure a newly-created partial directory can remain; do not publish it.
Dry run performs zero attachment signing/downloads and creates no vault directory.
Apply requires reviewed dry-run counts and rechecks them against a fresh snapshot.
No server writes, uploads, git operations, or repository privacy guarantees.
SHA-256 checks local byte integrity, not provenance without a trusted source digest;
magic checks are not full decoders, malware scanners, credential or image DLP.
`;
async function main(argv: string[]): Promise<void> {
  if (argv.length === 1 && argv[0] === "--help") {
    process.stdout.write(HELP);
    return;
  }
  const allowed = new Set([
    "--dry-run",
    "--apply",
    "--verification-file",
    "--ledger-id",
    "--reviewed-counts-file",
    "--out",
  ]);
  const args = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    requireSafe(allowed.has(flag) && !args.has(flag), "INVALID_ARGUMENTS");
    if (flag === "--dry-run" || flag === "--apply") args.set(flag, "true");
    else {
      requireSafe(
        !!argv[i + 1] && !argv[i + 1].startsWith("--"),
        "INVALID_ARGUMENTS"
      );
      args.set(flag, argv[++i]);
    }
  }
  requireSafe(
    args.has("--dry-run") !== args.has("--apply") &&
      args.has("--verification-file") &&
      args.has("--ledger-id"),
    "EXPLICIT_MODE_AND_VERIFICATION_REQUIRED"
  );
  const mode = args.has("--apply") ? "apply" : "dry-run";
  requireSafe(
    mode === "apply"
      ? args.has("--out") && args.has("--reviewed-counts-file")
      : !args.has("--out") && !args.has("--reviewed-counts-file"),
    "INVALID_MODE_ARGUMENTS"
  );
  uuid(args.get("--ledger-id")!);
  const config = (await readPrivateJson(
    args.get("--verification-file")!
  )) as Verification;
  const { url, forge, ownerOpenId } = verifyConfiguration(config, process.env);
  const reviewedCounts =
    mode === "apply"
      ? ((await readPrivateJson(args.get("--reviewed-counts-file")!)) as Counts)
      : undefined;
  // No importing the app's DB helper: it can initialize/write and uses dev fallbacks.
  const mysql = await import("mysql2/promise");
  const connection = await mysql.createConnection({
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)),
    ssl: {
      rejectUnauthorized: true,
      verifyIdentity: true,
      ...(process.env.OWNER_VAULT_MYSQL_CA_PEM
        ? { ca: process.env.OWNER_VAULT_MYSQL_CA_PEM }
        : {}),
    },
    dateStrings: true,
    decimalNumbers: false,
    supportBigNumbers: true,
    bigNumberStrings: true,
    multipleStatements: false,
    connectTimeout: 15000,
  });
  const db: ReadonlyDb = {
    async query(sql, values) {
      const [rows] = await connection.query({ sql, timeout: 30000 }, [
        ...values,
      ]);
      requireSafe(Array.isArray(rows), "INVALID_DATABASE_RESPONSE");
      return rows as Row[];
    },
  };
  try {
    const binding = await db.query(
      "SELECT DATABASE() AS databaseName, @@hostname AS serverHostname, @@port AS serverPort, @@server_uuid AS serverUuid LIMIT 1",
      []
    );
    verifyLiveDatabaseBinding(binding, config);
    await connection.query(
      "SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ"
    );
    await connection.query(
      "START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY"
    );
    await checkSchemaCoverage(db);
    // Storage helper is lazily imported only after explicit configuration checks.
    const storage = await import("../server/storage");
    // Global fetch fence is safe only in this one-shot sequential CLI, not a server.
    const sign = (key: string) =>
      fencedStorageSign(key, forge, storage.storageGetSignedUrl);
    const forbiddenStrings = Object.entries(process.env)
      .filter(
        ([key, value]) =>
          !!value &&
          value.length >= 8 &&
          /(?:SECRET|TOKEN|PASSWORD|API_KEY|PRIVATE_KEY|DATABASE_URL|OPEN_ID)/.test(
            key
          )
      )
      .map(([, value]) => value!);
    const counts = await runExport(
      {
        db,
        sign,
        download: raw => productionDownload(raw, config.attachmentHosts),
        validate: validateWithVault,
      },
      {
        mode,
        expectedOwnerId: config.expectedInternalUserId,
        ownerOpenId,
        ledgerId: args.get("--ledger-id")!,
        attachmentHosts: config.attachmentHosts,
        reviewedCounts,
        out: args.get("--out"),
        forbiddenStrings,
      }
    );
    process.stdout.write(JSON.stringify(counts) + "\n"); // types/counts only, both modes
  } finally {
    await connection.rollback().catch(() => {}); // no COMMIT, ever
    await connection.end().catch(() => {});
  }
}
const invokedDirectly =
  !!process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly)
  main(process.argv.slice(2)).catch(error => {
    const code =
      error instanceof ExportFailure
        ? error.code
        : "EXPORT_FAILED_NO_SUCCESS_PARTIAL_DIRECTORY_MAY_REMAIN";
    process.stderr.write(JSON.stringify({ ok: false, code }) + "\n");
    process.exitCode = 1;
  });
