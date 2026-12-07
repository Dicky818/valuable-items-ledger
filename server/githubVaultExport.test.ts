import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  checkSchemaCoverage,
  createPrivateOutput,
  fencedStorageSign,
  MAX_FILE_BYTES,
  readBoundedAttachment,
  readOwnerSnapshot,
  runExport,
  safeAttachmentKey,
  safeDownloadUrl,
  TABLES,
  validateWithVault,
  verifyConfiguration,
  verifyLiveDatabaseBinding,
  type Counts,
  type DownloadResponse,
  type ExportDependencies,
  type ExportOptions,
  type ReadonlyDb,
  type Row,
  type Snapshot,
  type Vault,
  type Verification,
} from "../scripts/export-owner-vault";

// All values and bytes in this suite are synthetic. Never uses app DB/storage/env.
const OWNER = 71;
const OPEN_ID = "synthetic-owner-openid-NEVER-PRINT";
const LEDGER = "11111111-1111-4111-8111-111111111111";
const HOST = "synthetic-storage.example.com";
const DATE = "2026-01-02 03:04:05.123456";
const ISO_DATE = "2026-01-02T03:04:05.123456";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
const hash = (data: string | Uint8Array) =>
  createHash("sha256").update(data).digest("hex");
function fixture(): Snapshot {
  const item = {
    id: 11,
    userId: OWNER,
    categoryId: 1,
    name: "Synthetic camera",
    merchantName: "Synthetic shop",
    purchaseAmount: "123.45",
    currency: "TWD",
    purchaseDate: "2026-01-02",
    warrantyExpiryDate: null,
    status: "owned",
    note: "Synthetic note",
    customFields: { Serial: "TEST-ONLY" },
    imageKey: `ledger/${OWNER}/camera_hash123.png`,
    imageUrl: "https://old-private.invalid/signed?SECRET=never-output",
    receiptDocumentId: 21,
    deletedAt: null,
    createdAt: DATE,
    updatedAt: DATE,
  };
  const analysis = {
    id: 31,
    userId: OWNER,
    receiptDocumentId: 21,
    source: "saved_proof",
    merchantName: "Synthetic shop",
    purchaseAmount: "123.45",
    currency: "TWD",
    purchaseDate: "2026-01-02",
    lineItems: [
      {
        name: "Synthetic camera",
        quantity: 1,
        purchaseAmount: 123.45,
        fieldConfidence: { name: "high", purchaseAmount: "medium" },
        evidence: ["Synthetic evidence"],
      },
    ],
    fieldConfidence: {
      merchantName: "high",
      purchaseAmount: "medium",
      currency: "high",
      purchaseDate: "low",
    },
    confidence: "medium",
    evidence: ["Synthetic evidence"],
    createdAt: DATE,
  };
  return {
    users: [
      {
        id: OWNER,
        name: "Synthetic owner",
        email: "never-output@example.com",
        openId: OPEN_ID,
        loginMethod: "secret-provider",
        role: "user",
        preferredCurrency: "TWD",
        warrantyReminderDays: 30,
        createdAt: DATE,
        updatedAt: DATE,
        lastSignedIn: DATE,
      },
    ],
    categories: [
      {
        id: 1,
        userId: null,
        ownerKey: 0,
        name: "System category",
        isSystem: 1,
        sortOrder: 1,
        createdAt: DATE,
        updatedAt: DATE,
      },
      {
        id: 2,
        userId: OWNER,
        ownerKey: OWNER,
        name: "Personal category",
        isSystem: 0,
        sortOrder: 9,
        createdAt: DATE,
        updatedAt: DATE,
      },
    ],
    items: [
      item,
      {
        ...item,
        id: 12,
        categoryId: 2,
        imageKey: null,
        imageUrl: null,
        name: "Recycled watch",
        deletedAt: DATE,
        status: "sold",
      },
    ],
    receiptDocuments: [
      {
        id: 21,
        userId: OWNER,
        fileKey: `ledger/${OWNER}/receipts/proof_hash123.png`,
        contentType: "image/png",
        createdAt: DATE,
      },
    ],
    receiptAnalysisHistory: [
      analysis,
      {
        ...analysis,
        id: 32,
        source: "capture",
        receiptDocumentId: null,
        lineItems: null,
        purchaseAmount: null,
        purchaseDate: null,
        merchantName: null,
        currency: null,
      },
    ],
    exchangeRates: [
      {
        id: 41,
        baseCurrency: "USD",
        quoteCurrency: "TWD",
        rate: "31.12345678",
        rateDate: "2026-01-02",
        provider: "Synthetic provider",
        fetchedAt: DATE,
      },
    ],
    itemPhotos: [
      {
        id: 51,
        itemId: 12,
        userId: OWNER,
        imageKey: `ledger/${OWNER}/photos/recycled_hash123.png`,
        sortOrder: 3,
        createdAt: DATE,
      },
    ],
  };
}
const TABLE_SQL: Record<string, keyof Snapshot> = {
  users: "users",
  categories: "categories",
  items: "items",
  receipt_documents: "receiptDocuments",
  receipt_analysis_history: "receiptAnalysisHistory",
  exchange_rates: "exchangeRates",
  item_photos: "itemPhotos",
};
function fakeDb(
  source = fixture(),
  resolvedId = OWNER
): ReadonlyDb & { calls: { sql: string; values: readonly unknown[] }[] } {
  const calls: { sql: string; values: readonly unknown[] }[] = [];
  return {
    calls,
    async query(sql, values) {
      calls.push({ sql, values });
      if (sql === "SELECT id FROM users WHERE openId = ? LIMIT 2")
        return [{ id: resolvedId }];
      if (sql === "SELECT id FROM users WHERE id = ? AND openId = ? LIMIT 2")
        return [{ id: resolvedId }];
      const name = /FROM `([a-z_]+)`/.exec(sql)?.[1];
      if (!name || !TABLE_SQL[name])
        throw new Error("Unexpected synthetic query");
      const table = TABLE_SQL[name];
      const lastId = values[values.length - 2] as number;
      const page = values[values.length - 1] as number;
      const fields = [...sql.split(" FROM ")[0].matchAll(/`([A-Za-z]+)`/g)].map(
        m => m[1]
      );
      return source[table]
        .filter(r => Number(r.id) > lastId)
        .slice(0, page)
        .map(row => {
          const projected = Object.fromEntries(
            fields.map(f => [f, structuredClone(row[f])])
          );
          if (table === "items")
            projected.legacyImageUrlPresent = row.imageUrl ? 1 : 0;
          return projected;
        });
    },
  };
}
function response(
  bytes = PNG,
  headers: Record<string, string | undefined> = {}
): DownloadResponse {
  return {
    status: 200,
    headers: {
      "content-type": "image/png",
      "content-length": String(bytes.length),
      ...headers,
    },
    body: (async function* () {
      yield bytes;
    })(),
  };
}
function dependencies(
  db: ReadonlyDb = fakeDb()
): ExportDependencies & {
  sign: ReturnType<typeof vi.fn>;
  download: ReturnType<typeof vi.fn>;
} {
  return {
    db,
    sign: vi.fn(
      async () => `https://${HOST}/synthetic?signature=not-a-real-key`
    ),
    download: vi.fn(async () => response()),
    validate: validateWithVault,
  };
}
function options(extra: Partial<ExportOptions> = {}): ExportOptions {
  return {
    mode: "dry-run",
    ownerOpenId: OPEN_ID,
    expectedOwnerId: OWNER,
    ledgerId: LEDGER,
    attachmentHosts: [HOST],
    ...extra,
  };
}
async function temp(): Promise<string> {
  const root = await mkdtemp(
    path.join(os.tmpdir(), "synthetic-owner-vault-test-")
  );
  roots.push(root);
  return root;
}
async function dry(deps = dependencies()): Promise<Counts> {
  return runExport(deps, options());
}

describe("read-only verified owner snapshot", () => {
  it("performs both directions of production-ID cross-check before reading business tables", async () => {
    const db = fakeDb();
    const snapshot = await readOwnerSnapshot(db, OPEN_ID, OWNER);
    expect(db.calls.slice(0, 2).map(c => c.values)).toEqual([
      [OPEN_ID],
      [OWNER, OPEN_ID],
    ]);
    expect(
      db.calls.every(c => /^SELECT\b/.test(c.sql) && /LIMIT/.test(c.sql))
    ).toBe(true);
    expect(
      db.calls.some(c =>
        /\b(INSERT|UPDATE|DELETE|COMMIT|FOR UPDATE)\b/.test(c.sql)
      )
    ).toBe(false);
    expect(Object.keys(snapshot)).toEqual([...TABLES]);
    expect(snapshot.users[0].email).toBeNull();
    expect(JSON.stringify(snapshot)).not.toContain("never-output@example.com");
    expect(JSON.stringify(snapshot)).not.toContain(OPEN_ID);
    expect(JSON.stringify(snapshot)).not.toContain("old-private");
    expect(snapshot.items[0].imageUrl).toBeNull();
    expect(snapshot.items[1].deletedAt).toBe(ISO_DATE);
    expect(snapshot.receiptAnalysisHistory).toHaveLength(2);
    expect(snapshot.receiptAnalysisHistory[0].lineItems).toEqual(
      fixture().receiptAnalysisHistory[0].lineItems
    );
    expect(snapshot.exchangeRates[0].rate).toBe("31.12345678");
    expect(snapshot.users[0].createdAt).toBe(ISO_DATE);
    const businessQueries = db.calls.slice(2);
    expect(
      businessQueries.every(
        c => !/`(?:openId|email|loginMethod|imageUrl)`/.test(c.sql)
      )
    ).toBe(true);
    expect(
      businessQueries
        .filter(c => !c.sql.includes("exchange_rates"))
        .every(c => c.values[0] === OWNER)
    ).toBe(true);
  });
  it("blocks dev/production owner confusion before any business query", async () => {
    const db = fakeDb(fixture(), 999);
    await expect(readOwnerSnapshot(db, OPEN_ID, OWNER)).rejects.toThrow(
      "PRODUCTION_OWNER_ID_MISMATCH"
    );
    expect(db.calls).toHaveLength(1);
  });
  it("does not accept a missing reverse owner match", async () => {
    const base = fakeDb();
    const db: ReadonlyDb = {
      query: (sql, values) =>
        sql.includes("id = ? AND openId")
          ? Promise.resolve([])
          : base.query(sql, values),
    };
    await expect(readOwnerSnapshot(db, OPEN_ID, OWNER)).rejects.toThrow(
      "REVERSE_OWNER_ID_MISMATCH"
    );
    expect(base.calls).toHaveLength(1);
  });
  it("keyset-paginates beyond legacy item/history API limits without omitting recycled rows", async () => {
    const src = fixture();
    src.items = Array.from({ length: 1001 }, (_, i) => ({
      ...src.items[1],
      id: i + 100,
    }));
    src.receiptAnalysisHistory = Array.from({ length: 65 }, (_, i) => ({
      ...src.receiptAnalysisHistory[1],
      id: i + 100,
    }));
    const db = fakeDb(src);
    const snapshot = await readOwnerSnapshot(db, OPEN_ID, OWNER);
    expect(snapshot.items).toHaveLength(1001);
    expect(snapshot.receiptAnalysisHistory).toHaveLength(65);
    expect(
      db.calls.filter(c => c.sql.includes("FROM `items`")).map(c => c.values[1])
    ).toEqual([0, 599, 1099]);
    expect(snapshot.items.every(r => r.deletedAt === ISO_DATE)).toBe(true);
  });
  it("blocks new/unknown app tables rather than claiming all-table coverage", async () => {
    const db: ReadonlyDb = {
      query: async () =>
        [...Object.keys(TABLE_SQL), "new_private_table"].map(tableName => ({
          tableName,
        })),
    };
    await expect(checkSchemaCoverage(db)).rejects.toThrow(
      "UNSUPPORTED_TABLE_COVERAGE"
    );
  });
  it("fails URL-only historical evidence without retrieving or printing the old URL", async () => {
    const src = fixture();
    src.items[0].imageKey = null;
    const deps = dependencies(fakeDb(src));
    await expect(dry(deps)).rejects.toThrow(
      "LEGACY_ATTACHMENT_WITHOUT_SAFE_KEY"
    );
    expect(deps.sign).not.toHaveBeenCalled();
  });
});

describe("dry-run/apply and real authoritative v1 validator (synthetic only)", () => {
  it("dry-run only returns types/counts; never signs, downloads or writes", async () => {
    const deps = dependencies();
    expect(await dry(deps)).toEqual({
      users: 1,
      categories: 2,
      receiptDocuments: 1,
      receiptAnalysisHistory: 2,
      items: 2,
      exchangeRates: 1,
      itemPhotos: 1,
      recycledItems: 1,
      attachments: 3,
    });
    expect(deps.sign).not.toHaveBeenCalled();
    expect(deps.download).not.toHaveBeenCalled();
  });
  it("produces an actual validator-accepted private vault, preserves all relations, deduplicates exact bytes", async () => {
    const root = await temp();
    const out = path.join(root, "new-vault");
    const deps = dependencies();
    const counts = await dry(deps);
    expect(
      await runExport(
        deps,
        options({ mode: "apply", out, reviewedCounts: counts })
      )
    ).toEqual(counts);
    const document = JSON.parse(
      await readFile(path.join(out, "ledger.json"), "utf8")
    ) as Vault;
    expect(document.ownerId).toBe(OWNER);
    expect(document.ledgerId).toBe(LEDGER);
    expect(document.tables.users[0].email).toBeNull();
    expect(document.tables.items.map(r => r.receiptDocumentId)).toEqual([
      21, 21,
    ]);
    expect(document.tables.items[1].deletedAt).toBe(ISO_DATE);
    expect(
      document.tables.receiptAnalysisHistory.map(r => r.receiptDocumentId)
    ).toEqual([21, null]);
    expect(document.tables.itemPhotos[0].itemId).toBe(12);
    expect(document.tables.itemPhotos[0].sortOrder).toBe(3);
    expect(document.tables.items[0].purchaseAmount).toBe("123.45");
    expect(document.tables.exchangeRates[0].rate).toBe("31.12345678");
    expect(deps.sign.mock.calls.map(args => args[0])).toEqual([
      `ledger/${OWNER}/camera_hash123.png`,
      `ledger/${OWNER}/photos/recycled_hash123.png`,
      `ledger/${OWNER}/receipts/proof_hash123.png`,
    ]);
    expect(await readdir(path.join(out, "attachments"))).toEqual([
      `${hash(PNG)}.png`,
    ]);
    expect((await stat(out)).mode & 0o777).toBe(0o700);
    expect((await stat(path.join(out, "attachments"))).mode & 0o777).toBe(
      0o700
    );
    expect((await stat(path.join(out, "ledger.json"))).mode & 0o777).toBe(
      0o600
    );
    expect(
      (await stat(path.join(out, "attachments", `${hash(PNG)}.png`))).mode &
        0o777
    ).toBe(0o600);
    await expect(validateWithVault(document, out)).resolves.toBeUndefined();
    const text = JSON.stringify(document);
    for (const forbidden of [
      OPEN_ID,
      "never-output@example.com",
      "old-private",
      "https:",
      "secret-provider",
      "signature=",
    ])
      expect(text).not.toContain(forbidden);
    // Proven validator hash checks, not just JSON shape acceptance.
    await writeFile(
      path.join(out, "attachments", `${hash(PNG)}.png`),
      Buffer.from("tampered synthetic bytes")
    );
    await expect(validateWithVault(document, out)).rejects.toThrow(
      "VAULT_VALIDATION_FAILED"
    );
  });
  it("requires reviewed dry-run counts and rejects changed snapshot counts before output creation", async () => {
    const root = await temp();
    const out = path.join(root, "must-not-exist");
    const deps = dependencies();
    await expect(
      runExport(deps, options({ mode: "apply", out }))
    ).rejects.toThrow("REVIEWED_DRY_RUN_COUNTS_REQUIRED_OR_CHANGED");
    const counts = await dry(deps);
    await expect(
      runExport(
        deps,
        options({ mode: "apply", out, reviewedCounts: { ...counts, items: 0 } })
      )
    ).rejects.toThrow("REVIEWED_DRY_RUN_COUNTS_REQUIRED_OR_CHANGED");
    expect(await readdir(root)).toEqual([]);
    expect(deps.sign).not.toHaveBeenCalled();
  });
  it("shared receipt key is fetched once, preserving distinct row IDs and all foreign keys", async () => {
    const src = fixture();
    src.receiptDocuments.push({ ...src.receiptDocuments[0], id: 22 });
    src.items[1].receiptDocumentId = 22;
    const deps = dependencies(fakeDb(src));
    const root = await temp();
    const out = path.join(root, "new-vault");
    const counts = await dry(deps);
    expect(counts.attachments).toBe(3);
    expect(counts.receiptDocuments).toBe(2);
    await runExport(
      deps,
      options({ mode: "apply", out, reviewedCounts: counts })
    );
    expect(
      deps.sign.mock.calls.filter(args => args[0].includes("/receipts/"))
    ).toHaveLength(1);
    const doc = JSON.parse(
      await readFile(path.join(out, "ledger.json"), "utf8")
    );
    expect(doc.tables.items.map((r: Row) => r.receiptDocumentId)).toEqual([
      21, 22,
    ]);
  });
  it.each([
    [
      "cross-owner photo",
      (s: Snapshot) => {
        s.items[0].imageKey = "ledger/999/cross-owner.png";
      },
      "UNSAFE_OWNER_ATTACHMENT_NAMESPACE",
    ],
    [
      "dangling receipt",
      (s: Snapshot) => {
        s.items[0].receiptDocumentId = 999;
      },
      "VAULT_VALIDATION_FAILED",
    ],
    [
      "foreign-owner row",
      (s: Snapshot) => {
        s.itemPhotos[0].userId = 999;
      },
      "VAULT_VALIDATION_FAILED",
    ],
    [
      "URL in free text",
      (s: Snapshot) => {
        s.items[0].note = "See https://private.invalid/receipt";
      },
      "VAULT_VALIDATION_FAILED",
    ],
    [
      "email in free text",
      (s: Snapshot) => {
        s.items[0].note = "private@example.com";
      },
      "PRIVATE_IDENTITY_IN_BUSINESS_TEXT",
    ],
    [
      "openId in free text",
      (s: Snapshot) => {
        s.items[0].note = OPEN_ID;
      },
      "PRIVATE_IDENTITY_IN_BUSINESS_TEXT",
    ],
    [
      "credential in JSON",
      (s: Snapshot) => {
        s.items[0].customFields = { password: "synthetic" };
      },
      "VAULT_VALIDATION_FAILED",
    ],
    [
      "float decimal",
      (s: Snapshot) => {
        s.items[0].purchaseAmount = 123.45;
      },
      "VAULT_VALIDATION_FAILED",
    ],
  ])(
    "fails before any attachment or output for %s",
    async (_label, mutate, code) => {
      const src = fixture();
      mutate(src);
      const deps = dependencies(fakeDb(src));
      const root = await temp();
      await expect(
        runExport(
          deps,
          options({
            mode: "apply",
            out: path.join(root, "new-vault"),
            reviewedCounts: {},
          })
        )
      ).rejects.toThrow(code);
      expect(deps.sign).not.toHaveBeenCalled();
      expect(await readdir(root)).toEqual([]);
    }
  );
  it("never reports success or creates ledger.json when any required attachment is missing", async () => {
    const deps = dependencies();
    const counts = await dry(deps);
    const root = await temp();
    const out = path.join(root, "partial");
    deps.download.mockImplementationOnce(async () => ({
      ...response(),
      status: 404,
    }));
    await expect(
      runExport(deps, options({ mode: "apply", out, reviewedCounts: counts }))
    ).rejects.toThrow("ATTACHMENT_UNAVAILABLE_OR_REDIRECT");
    expect(await readdir(out)).toEqual(["attachments"]);
  });
  it("does not bypass final validator failure and does not return counts", async () => {
    const deps = dependencies();
    const counts = await dry(deps);
    const root = await temp();
    const validate = deps.validate;
    deps.validate = async (doc, dir) => {
      if (dir) throw new Error("synthetic final verification failure");
      await validate(doc);
    };
    await expect(
      runExport(
        deps,
        options({
          mode: "apply",
          out: path.join(root, "partial"),
          reviewedCounts: counts,
        })
      )
    ).rejects.toThrow("synthetic final verification failure");
  });
});

describe("per-file safe namespace, transport, MIME, length and signature", () => {
  it.each([
    "ledger/72/x.png",
    "ledger/71/../x.png",
    "/ledger/71/x.png",
    "ledger/71/%2e%2e/x.png",
    "ledger/71/x.png?token=x",
    "ledger/71/x.svg",
    "ledger/71/receipts/x.png",
    "ledger/71/other/x.png",
    "ledger/71/x.PnG",
  ])("rejects unsafe photo key %s", key => {
    expect(() => safeAttachmentKey(key, OWNER, "photo")).toThrow(
      "UNSAFE_OWNER_ATTACHMENT_NAMESPACE"
    );
  });
  it("does not infer MIME from a disagreement with recorded receipt MIME", () => {
    expect(() =>
      safeAttachmentKey(
        "ledger/71/receipts/x.png",
        OWNER,
        "receipt",
        "image/jpeg"
      )
    ).toThrow("ATTACHMENT_METADATA_TYPE_MISMATCH");
  });
  it.each([
    `http://${HOST}/x`,
    "https://127.0.0.1/x",
    "https://localhost/x",
    "https://other.example.com/x",
    `https://user:secret@${HOST}/x`,
    `https://${HOST}:444/x`,
    `https://${HOST}/x#fragment`,
    "file:///secret",
  ])("rejects unsafe signed transport %s", url => {
    expect(() => safeDownloadUrl(url, [HOST])).toThrow();
  });
  it("allows only explicitly reviewed HTTPS hostname (query is used internally, not saved)", () => {
    expect(
      safeDownloadUrl(`https://${HOST}/synthetic?sig=private`, [HOST]).hostname
    ).toBe(HOST);
  });
  it.each([301, 302, 307, 403, 404, 500])(
    "rejects status %s without following redirects",
    async status => {
      await expect(
        readBoundedAttachment({ ...response(), status }, "image/png")
      ).rejects.toThrow("ATTACHMENT_UNAVAILABLE_OR_REDIRECT");
    }
  );
  it("rejects MIME mismatch, encoding, empty/truncated/oversized response and wrong bytes", async () => {
    await expect(
      readBoundedAttachment(
        response(PNG, { "content-type": "image/jpeg" }),
        "image/png"
      )
    ).rejects.toThrow("ATTACHMENT_RESPONSE_TYPE_MISMATCH");
    await expect(
      readBoundedAttachment(
        response(PNG, { "content-encoding": "gzip" }),
        "image/png"
      )
    ).rejects.toThrow("ATTACHMENT_ENCODING_FORBIDDEN");
    await expect(
      readBoundedAttachment(
        response(PNG, { "content-length": String(PNG.length + 1) }),
        "image/png"
      )
    ).rejects.toThrow("ATTACHMENT_TRUNCATED_OR_EMPTY");
    await expect(
      readBoundedAttachment(
        response(PNG, { "content-length": String(MAX_FILE_BYTES + 1) }),
        "image/png"
      )
    ).rejects.toThrow("ATTACHMENT_SIZE_LIMIT");
    await expect(
      readBoundedAttachment(
        response(Buffer.alloc(0), { "content-length": undefined }),
        "image/png"
      )
    ).rejects.toThrow("ATTACHMENT_TRUNCATED_OR_EMPTY");
    await expect(
      readBoundedAttachment(
        response(Buffer.from("<html>not an image</html>")),
        "image/png"
      )
    ).rejects.toThrow("ATTACHMENT_MAGIC_MISMATCH");
    const chunks = (async function* () {
      yield Buffer.alloc(MAX_FILE_BYTES);
      yield Buffer.from([1]);
    })();
    await expect(
      readBoundedAttachment(
        { status: 200, headers: { "content-type": "image/png" }, body: chunks },
        "image/png"
      )
    ).rejects.toThrow("ATTACHMENT_SIZE_LIMIT");
  });
});

describe("new private outside-project directory only", () => {
  it("rejects existing directories and leaves their content untouched", async () => {
    const root = await temp();
    await writeFile(path.join(root, "untouched"), "synthetic");
    await expect(createPrivateOutput(root)).rejects.toThrow(
      "OUTPUT_ALREADY_EXISTS"
    );
    expect(await readFile(path.join(root, "untouched"), "utf8")).toBe(
      "synthetic"
    );
  });
  it("rejects project-tree paths and symlinks into/outside the tree", async () => {
    const root = await temp();
    const project = path.join(root, "project");
    await mkdir(project);
    await expect(
      createPrivateOutput(path.join(project, "new-vault"), project)
    ).rejects.toThrow("OUTPUT_INSIDE_PROJECT_FORBIDDEN");
    await symlink(project, path.join(root, "alias"));
    await expect(
      createPrivateOutput(path.join(root, "alias", "new-vault"), project)
    ).rejects.toThrow("SYMLINK_PATH_FORBIDDEN");
    expect(await readdir(project)).toEqual([]);
  });
  it("rejects relative output and nonexistent parent directories", async () => {
    await expect(createPrivateOutput("relative-vault")).rejects.toThrow(
      "OUTPUT_MUST_BE_ABSOLUTE_NORMALIZED"
    );
    const root = await temp();
    await expect(
      createPrivateOutput(path.join(root, "missing", "vault"))
    ).rejects.toThrow();
    expect(await readdir(root)).toEqual([]);
  });
});

describe("independently verified production configuration (no network)", () => {
  const dbUrl =
    "mysql://synthetic-readonly:synthetic-password@db.example.com:3306/synthetic_production";
  const forgeUrl = "https://forge.example.com/";
  const config: Verification = {
    productionSite: "https://production.example.com",
    productionDeploymentId: "synthetic-prod-deployment",
    ownerIdConfirmedOnProduction: true,
    databaseBindingIndependentlyConfirmed: true,
    expectedInternalUserId: OWNER,
    expectedDatabaseHost: "db.example.com",
    expectedDatabasePort: 3306,
    expectedDatabaseName: "synthetic_production",
    expectedDatabaseServerHostname: "synthetic-db-server",
    expectedDatabaseServerPort: 3306,
    expectedDatabaseServerUuid: "22222222-2222-4222-8222-222222222222",
    expectedDatabaseUrlSha256: hash(dbUrl),
    expectedForgeApiUrlSha256: hash(forgeUrl),
    attachmentHosts: [HOST],
  };
  const env = {
    NODE_ENV: "production",
    OWNER_VAULT_DATABASE_URL: dbUrl,
    OWNER_OPEN_ID: OPEN_ID,
    BUILT_IN_FORGE_API_URL: forgeUrl,
    BUILT_IN_FORGE_API_KEY: "synthetic-key",
  };
  it("accepts exact independently attested fingerprints only", () => {
    expect(verifyConfiguration(config, env).url.hostname).toBe(
      "db.example.com"
    );
  });
  it("never uses DATABASE_URL dev fallback", () => {
    expect(() =>
      verifyConfiguration(config, {
        ...env,
        OWNER_VAULT_DATABASE_URL: undefined,
        DATABASE_URL: dbUrl,
      })
    ).toThrow("EXPLICIT_PRODUCTION_CONFIGURATION_REQUIRED");
  });
  it("blocks dev mode, a different DB, ID not confirmed in prod, storage fingerprint mismatch", () => {
    expect(() =>
      verifyConfiguration(config, { ...env, NODE_ENV: "development" })
    ).toThrow("INDEPENDENT_PRODUCTION_CONFIRMATION_REQUIRED");
    expect(() =>
      verifyConfiguration(config, {
        ...env,
        OWNER_VAULT_DATABASE_URL: dbUrl.replace(
          "synthetic_production",
          "synthetic_dev"
        ),
      })
    ).toThrow("PRODUCTION_DATABASE_FINGERPRINT_MISMATCH");
    expect(() =>
      verifyConfiguration(
        {
          ...config,
          ownerIdConfirmedOnProduction: false,
        } as unknown as Verification,
        env
      )
    ).toThrow("INDEPENDENT_PRODUCTION_CONFIRMATION_REQUIRED");
    expect(() =>
      verifyConfiguration(config, {
        ...env,
        BUILT_IN_FORGE_API_URL: "https://dev-forge.example.com/",
      })
    ).toThrow("PRODUCTION_STORAGE_FINGERPRINT_MISMATCH");
  });
  it("requires and checks actual database, server hostname, port and UUID independently", () => {
    const good = {
      databaseName: config.expectedDatabaseName,
      serverHostname: config.expectedDatabaseServerHostname,
      serverPort: config.expectedDatabaseServerPort,
      serverUuid: config.expectedDatabaseServerUuid,
    };
    expect(() => verifyLiveDatabaseBinding([good], config)).not.toThrow();
    for (const field of Object.keys(good))
      expect(() =>
        verifyLiveDatabaseBinding(
          [{ ...good, [field]: "synthetic-wrong" }],
          config
        )
      ).toThrow("LIVE_PRODUCTION_DATABASE_BINDING_MISMATCH");
    expect(() => verifyLiveDatabaseBinding([], config)).toThrow(
      "LIVE_PRODUCTION_DATABASE_BINDING_MISMATCH"
    );
  });
});

describe("bounded existing storageGetSignedUrl fetch fence (mocked fetch only)", () => {
  const forge = new URL("https://synthetic-forge.example.com/");
  const key = "ledger/71/receipts/synthetic.png";
  const helper = async () => {
    const target = new URL("v1/storage/presign/get", forge);
    target.searchParams.set("path", key);
    const resp = await fetch(target, {
      headers: { Authorization: "Bearer synthetic-private-key" },
    });
    return ((await resp.json()) as { url: string }).url;
  };
  it("calls only reviewed GET presign endpoint, forces redirect:error and bounded time, restores fetch", async () => {
    const original = globalThis.fetch;
    const mock = vi.fn(
      async () =>
        new Response(JSON.stringify({ url: `https://${HOST}/synthetic` }), {
          headers: { "content-type": "application/json" },
        })
    );
    globalThis.fetch = mock as typeof fetch;
    try {
      expect(await fencedStorageSign(key, forge, helper)).toBe(
        `https://${HOST}/synthetic`
      );
      const [, init] = mock.mock.calls[0] as unknown as [URL, RequestInit];
      expect(init.redirect).toBe("error");
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(globalThis.fetch).toBe(mock);
    } finally {
      globalThis.fetch = original;
    }
  });
  it.each([
    "https://other.example.com/v1/storage/presign/get",
    "https://synthetic-forge.example.com/v1/storage/presign/put",
  ])("refuses unreviewed request %s before fetch", async target => {
    const original = globalThis.fetch;
    const mock = vi.fn();
    globalThis.fetch = mock;
    try {
      await expect(
        fencedStorageSign(key, forge, async () => {
          await fetch(target);
          return "unused";
        })
      ).rejects.toThrow("ATTACHMENT_SIGNING_FAILED");
      expect(mock).not.toHaveBeenCalled();
      expect(globalThis.fetch).toBe(mock);
    } finally {
      globalThis.fetch = original;
    }
  });
  it("rejects oversized signing JSON and any redirect without leaking arbitrary response", async () => {
    const original = globalThis.fetch;
    try {
      for (const resp of [
        new Response("x".repeat(65537), {
          headers: { "content-type": "application/json" },
        }),
        new Response("synthetic-secret-response", {
          status: 307,
          headers: { Location: "http://untrusted.invalid/secret" },
        }),
      ]) {
        const mock = vi.fn(async () => resp);
        globalThis.fetch = mock as typeof fetch;
        await expect(fencedStorageSign(key, forge, helper)).rejects.toThrow(
          "ATTACHMENT_SIGNING_FAILED"
        );
        expect(globalThis.fetch).toBe(mock);
      }
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("known credential exact-match blocking", () => {
  it("blocks configured private keys inside business text before any signing", async () => {
    const src = fixture();
    src.items[0].note = "accidental synthetic-private-key";
    const deps = dependencies(fakeDb(src));
    await expect(
      runExport(deps, options({ forbiddenStrings: ["synthetic-private-key"] }))
    ).rejects.toThrow("KNOWN_SECRET_IN_BUSINESS_TEXT");
    expect(deps.sign).not.toHaveBeenCalled();
  });
  it("blocks known openId/credential literal embedded in attachment bytes", async () => {
    const deps = dependencies();
    const root = await temp();
    const out = path.join(root, "partial");
    const counts = await dry(deps);
    deps.download.mockImplementationOnce(async () =>
      response(Buffer.concat([PNG, Buffer.from(OPEN_ID)]))
    );
    await expect(
      runExport(deps, options({ mode: "apply", out, reviewedCounts: counts }))
    ).rejects.toThrow("KNOWN_SECRET_IN_ATTACHMENT_BYTES");
    expect(await readdir(path.join(out, "attachments"))).toEqual([]);
  });
});
