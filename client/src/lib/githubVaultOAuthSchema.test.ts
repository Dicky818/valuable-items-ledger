import { createHash, webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  changeGithubVaultItem,
  validateGithubVault,
  verifyGithubVaultBinding,
  type GithubVaultDocument,
} from "./githubVaultOAuthSchema";
const expected = {
  ledgerId: "11111111-1111-4111-8111-111111111111",
  ledgerOwnerId: 1,
};
const timestamp = "2026-01-02T03:04:05.123456+08:00";
function fixture(): GithubVaultDocument {
  return {
    format: "valuable-items-ledger-vault",
    version: 1,
    ledgerId: expected.ledgerId,
    ownerId: 1,
    tables: {
      users: [
        {
          id: 1,
          name: "Synthetic owner",
          email: null,
          role: "user",
          preferredCurrency: "TWD",
          warrantyReminderDays: 30,
          createdAt: timestamp,
          updatedAt: timestamp,
          lastSignedIn: timestamp,
        },
      ],
      categories: [
        {
          id: 3,
          userId: null,
          ownerKey: 0,
          name: "相機",
          isSystem: 1,
          sortOrder: 9,
          createdAt: timestamp,
          updatedAt: timestamp,
        },
      ],
      receiptDocuments: [
        {
          id: 4,
          userId: 1,
          fileKey: {
            path: `attachments/${"a".repeat(64)}.pdf`,
            sha256: "a".repeat(64),
          },
          contentType: "application/pdf",
          createdAt: timestamp,
        },
      ],
      receiptAnalysisHistory: [
        {
          id: 5,
          userId: 1,
          receiptDocumentId: 4,
          source: "saved_proof",
          merchantName: "Synthetic",
          purchaseAmount: "12.34",
          currency: "TWD",
          purchaseDate: "2024-02-29",
          lineItems: [
            {
              name: "Line",
              quantity: 0.5,
              purchaseAmount: 6.17,
              fieldConfidence: { name: "high", purchaseAmount: "low" },
              evidence: ["Synthetic evidence"],
            },
          ],
          fieldConfidence: {
            merchantName: "high",
            purchaseAmount: "medium",
            currency: "low",
            purchaseDate: "high",
          },
          confidence: "medium",
          evidence: [],
          createdAt: timestamp,
        },
      ],
      items: [
        {
          id: 10,
          userId: 1,
          categoryId: 3,
          name: "Synthetic camera",
          merchantName: "Store",
          purchaseAmount: "1234.50",
          currency: "TWD",
          purchaseDate: "2024-02-29",
          warrantyExpiryDate: "2027-12-01",
          status: "sold",
          note: "Keep original note",
          customFields: { model: "Synthetic" },
          imageKey: {
            path: `attachments/${"b".repeat(64)}.jpg`,
            sha256: "b".repeat(64),
          },
          imageUrl: null,
          receiptDocumentId: 4,
          deletedAt: null,
          createdAt: timestamp,
          updatedAt: timestamp,
        },
      ],
      exchangeRates: [
        {
          id: 9,
          baseCurrency: "USD",
          quoteCurrency: "TWD",
          rate: "32.12345678",
          rateDate: "2026-01-01",
          provider: "historical",
          fetchedAt: timestamp,
        },
      ],
      itemPhotos: [
        {
          id: 6,
          itemId: 10,
          userId: 1,
          imageKey: {
            path: `attachments/${"b".repeat(64)}.jpg`,
            sha256: "b".repeat(64),
          },
          sortOrder: 7,
          createdAt: timestamp,
        },
      ],
    },
  };
}
describe("strict GitHub vault v1 format", () => {
  it("accepts all authoritative tables without normalizing original rows, offsets, decimals, nulls or ordering", () => {
    const doc = fixture();
    expect(validateGithubVault(doc, expected)).toBe(doc);
  });
  it("edits five fields only and retains all other fields, table objects and metadata", () => {
    const doc = fixture();
    const draft = {
      name: "New name",
      categoryId: 3,
      purchaseAmount: "0.01",
      currency: "USD",
      purchaseDate: "2026-12-01",
    };
    const next = changeGithubVaultItem(
      doc,
      expected,
      { type: "edit", id: 10, draft },
      "2026-12-01T00:00:00Z"
    );
    expect(next.tables.items[0]).toEqual({
      ...doc.tables.items[0],
      ...draft,
      updatedAt: "2026-12-01T00:00:00Z",
    });
    expect(next.tables.receiptAnalysisHistory).toBe(
      doc.tables.receiptAnalysisHistory
    );
    expect(next.tables.receiptDocuments).toBe(doc.tables.receiptDocuments);
    expect(next.tables.itemPhotos).toBe(doc.tables.itemPhotos);
    expect(next.tables.exchangeRates).toBe(doc.tables.exchangeRates);
    expect(doc.tables.items[0].name).toBe("Synthetic camera");
  });
  it("soft deletes and restores while keeping original IDs, attachment links, status and source times", () => {
    const doc = fixture();
    const removed = changeGithubVaultItem(
      doc,
      expected,
      { type: "delete", id: 10 },
      "2026-12-01T00:00:00Z"
    );
    expect(removed.tables.items[0]).toEqual({
      ...doc.tables.items[0],
      deletedAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    });
    const restored = changeGithubVaultItem(
      removed,
      expected,
      { type: "restore", id: 10 },
      "2026-12-02T00:00:00Z"
    );
    expect(restored.tables.items[0]).toEqual({
      ...doc.tables.items[0],
      updatedAt: "2026-12-02T00:00:00Z",
    });
  });
  it("adds only an explicitly requested item with complete schema columns, not synthetic source rows", () => {
    const doc = fixture();
    const draft = {
      name: "Added",
      categoryId: 3,
      purchaseAmount: "12.00",
      currency: "TWD",
      purchaseDate: "2026-01-01",
    };
    const next = changeGithubVaultItem(
      doc,
      expected,
      { type: "add", draft },
      "2026-12-01T00:00:00Z"
    );
    expect(next.tables.items).toHaveLength(2);
    expect(next.tables.items[0]).toBe(doc.tables.items[0]);
    expect(next.tables.items[1]).toMatchObject({
      id: 11,
      userId: 1,
      ...draft,
      status: "owned",
      note: null,
      imageUrl: null,
      deletedAt: null,
    });
    expect(Object.keys(next.tables.items[1]).sort()).toEqual(
      Object.keys(doc.tables.items[0]).sort()
    );
  });
  it.each([
    "owner",
    "uuid",
    "extra",
    "missing",
    "duplicate",
    "category-fk",
    "receipt-fk",
    "photo-fk",
    "system-owner",
    "rate-duplicate",
    "invalid-day",
    "invalid-time",
    "decimal-number",
    "decimal-precision",
    "public-url",
    "secret-value",
    "secret-key",
    "prototype-key",
    "attachment-path",
    "conflicting-hash",
  ])("rejects %s without returning a partial or empty vault", reason => {
    const doc = fixture() as any;
    if (reason === "owner") doc.ownerId = 2;
    if (reason === "uuid")
      doc.ledgerId = "22222222-2222-4222-8222-222222222222";
    if (reason === "extra")
      doc.tables.items[0].unknownCurrentField =
        "preserve or reject, never drop";
    if (reason === "missing") delete doc.tables.items[0].note;
    if (reason === "duplicate")
      doc.tables.items.push({ ...doc.tables.items[0] });
    if (reason === "category-fk") doc.tables.items[0].categoryId = 100;
    if (reason === "receipt-fk") doc.tables.items[0].receiptDocumentId = 100;
    if (reason === "photo-fk") doc.tables.itemPhotos[0].itemId = 100;
    if (reason === "system-owner") doc.tables.categories[0].ownerKey = 1;
    if (reason === "rate-duplicate")
      doc.tables.exchangeRates.push({ ...doc.tables.exchangeRates[0], id: 12 });
    if (reason === "invalid-day")
      doc.tables.items[0].purchaseDate = "2023-02-29";
    if (reason === "invalid-time")
      doc.tables.items[0].createdAt = "2026-01-02T25:00:00";
    if (reason === "decimal-number")
      doc.tables.items[0].purchaseAmount = 1234.5;
    if (reason === "decimal-precision")
      doc.tables.items[0].purchaseAmount = "1.234";
    if (reason === "public-url")
      doc.tables.items[0].note = "https://external.example/private";
    if (reason === "secret-value")
      doc.tables.items[0].note = `ghp_${"x".repeat(30)}`;
    if (reason === "secret-key")
      doc.tables.items[0].customFields = { access_token: "not allowed" };
    if (reason === "prototype-key")
      doc.tables.items[0].customFields = JSON.parse('{"__proto__":"no"}');
    if (reason === "attachment-path")
      doc.tables.items[0].imageKey.path = "attachments/../secret.jpg";
    if (reason === "conflicting-hash")
      doc.tables.itemPhotos[0].imageKey.sha256 = "c".repeat(64);
    expect(() => validateGithubVault(doc, expected)).toThrow("未通過 v1");
  });
  it("does not invoke dangerous getters or toJSON hooks", () => {
    const doc = fixture();
    let called = false;
    Object.defineProperty(doc, "tables", {
      enumerable: true,
      get() {
        called = true;
        throw new Error("secret");
      },
    });
    expect(() => validateGithubVault(doc, expected)).toThrow();
    expect(called).toBe(false);
  });
  it("refuses mutation of an unsupported schema and never drops an unknown current field", () => {
    const doc = fixture() as any;
    doc.tables.items[0].futureField = "retain me";
    expect(() =>
      changeGithubVaultItem(doc, expected, { type: "delete", id: 10 })
    ).toThrow();
    expect(doc.tables.items[0].futureField).toBe("retain me");
    expect(doc.tables.items[0].deletedAt).toBeNull();
  });
  it("does not synthesize users/categories when an existing vault is genuinely blank", () => {
    const doc: GithubVaultDocument = {
      format: "valuable-items-ledger-vault",
      version: 1,
      ledgerId: expected.ledgerId,
      ownerId: 1,
      tables: {
        users: [],
        categories: [],
        items: [],
        receiptDocuments: [],
        receiptAnalysisHistory: [],
        itemPhotos: [],
        exchangeRates: [],
      },
    };
    expect(validateGithubVault(doc, expected)).toBe(doc);
    expect(() =>
      changeGithubVaultItem(doc, expected, {
        type: "add",
        draft: {
          name: "Added",
          categoryId: 1,
          purchaseAmount: "12.00",
          currency: "TWD",
          purchaseDate: "2026-01-01",
        },
      })
    ).toThrow();
  });
});

describe("independently imported private ledger binding", () => {
  const hash = (
    ledgerId = expected.ledgerId,
    ownerId = expected.ledgerOwnerId
  ) =>
    createHash("sha256")
      .update(`ledger-binding-v1:${ledgerId}:${ownerId}`, "utf8")
      .digest("hex");
  beforeEach(() => vi.stubGlobal("crypto", webcrypto));
  afterEach(() => vi.unstubAllGlobals());

  it("hashes the exact domain-separated UTF8 identity before deriving expected schema values", async () => {
    const input = fixture();
    const digest = vi.fn(webcrypto.subtle.digest.bind(webcrypto.subtle));
    vi.stubGlobal("crypto", { subtle: { digest } });
    const verified = await verifyGithubVaultBinding(input, hash());
    expect(digest).toHaveBeenCalledOnce();
    expect(digest.mock.calls[0][0]).toBe("SHA-256");
    expect(
      new TextDecoder().decode(digest.mock.calls[0][1] as Uint8Array)
    ).toBe(`ledger-binding-v1:${expected.ledgerId}:1`);
    expect(verified.expected).toEqual(expected);
    expect(verified.document).toEqual(input);
    expect(verified.document).not.toBe(input);
    expect(Object.isFrozen(verified)).toBe(true);
    expect(Object.isFrozen(verified.expected)).toBe(true);
    expect(Object.isFrozen(verified.document.tables.items[0])).toBe(true);
    expect(Object.isFrozen(input)).toBe(false);
  });

  it.each(["owner", "uuid", "hash"])(
    "rejects a valid-schema %s mismatch",
    async field => {
      const doc = fixture();
      const importedHash =
        field === "owner"
          ? hash(expected.ledgerId, 2)
          : field === "uuid"
            ? hash("22222222-2222-4222-8222-222222222222")
            : "a".repeat(64);
      await expect(verifyGithubVaultBinding(doc, importedHash)).rejects.toThrow(
        "未通過 v1"
      );
    }
  );

  it.each(["1", 0, -1, 1.5, 2147483648, NaN, Infinity, null])(
    "rejects a noncanonical numeric owner %s before hashing",
    async owner => {
      const doc = fixture() as any;
      doc.ownerId = owner;
      const digest = vi.fn();
      vi.stubGlobal("crypto", { subtle: { digest } });
      await expect(verifyGithubVaultBinding(doc, hash())).rejects.toThrow();
      expect(digest).not.toHaveBeenCalled();
    }
  );

  it.each([
    "11111111-1111-4111-8111-11111111111A",
    "00000000-0000-0000-0000-000000000000",
    "11111111111141118111111111111111",
    " 11111111-1111-4111-8111-111111111111",
  ])(
    "rejects noncanonical UUID %s even if its literal hash matches",
    async ledgerId => {
      const doc = { ...fixture(), ledgerId };
      await expect(
        verifyGithubVaultBinding(doc, hash(ledgerId))
      ).rejects.toThrow();
    }
  );

  it.each(["extra", "missing", "relation", "safety"])(
    "does not weaken exact schema or safety checks after matching identity: %s",
    async problem => {
      const doc = fixture() as any;
      if (problem === "extra")
        doc.tables.items[0].futureField = "keep or reject";
      if (problem === "missing") delete doc.tables.items[0].note;
      if (problem === "relation") doc.tables.items[0].categoryId = 100;
      if (problem === "safety")
        doc.tables.items[0].note = "https://external.example/private";
      await expect(verifyGithubVaultBinding(doc, hash())).rejects.toThrow(
        "未通過 v1"
      );
    }
  );

  it("isolates the entire document from mutations while the digest is pending", async () => {
    const input = fixture();
    let release!: (value: ArrayBuffer) => void;
    const pending = new Promise<ArrayBuffer>(resolve => {
      release = resolve;
    });
    vi.stubGlobal("crypto", { subtle: { digest: () => pending } });
    const verification = verifyGithubVaultBinding(input, hash());
    input.ledgerId = "22222222-2222-4222-8222-222222222222";
    input.ownerId = 2;
    (input.tables.items[0] as any).futureField = "mutated during digest";
    release(Uint8Array.from(Buffer.from(hash(), "hex")).buffer);
    const verified = await verification;
    expect(verified.document).toEqual(fixture());
    expect(verified.expected).toEqual(expected);
    expect(() => {
      verified.document.ownerId = 2;
    }).toThrow();
  });

  it("checks every mutation against the verified identity and rechecks the fingerprint", async () => {
    const verified = await verifyGithubVaultBinding(fixture(), hash());
    const changed = changeGithubVaultItem(
      verified.document,
      verified.expected,
      { type: "delete", id: 10 }
    );
    const next = await verifyGithubVaultBinding(changed, hash());
    expect(next.expected).toEqual(verified.expected);
    expect(next.document.tables.items[0].deletedAt).not.toBeNull();
    await expect(
      verifyGithubVaultBinding(changed, hash(expected.ledgerId, 2))
    ).rejects.toThrow();
    expect(() =>
      changeGithubVaultItem({ ...changed, ownerId: 2 }, verified.expected, {
        type: "restore",
        id: 10,
      })
    ).toThrow();
  });

  it("fails closed without WebCrypto or when digest fails", async () => {
    vi.stubGlobal("crypto", {});
    await expect(verifyGithubVaultBinding(fixture(), hash())).rejects.toThrow();
    vi.stubGlobal("crypto", {
      subtle: { digest: vi.fn().mockRejectedValue(new Error("failure")) },
    });
    await expect(verifyGithubVaultBinding(fixture(), hash())).rejects.toThrow(
      "未通過 v1"
    );
  });

  it("never invokes getters or serialization hooks while checking a binding", async () => {
    const doc = fixture();
    const hook = vi.fn(() => expected.ledgerId);
    Object.defineProperty(doc, "ledgerId", { enumerable: true, get: hook });
    await expect(verifyGithubVaultBinding(doc, hash())).rejects.toThrow();
    expect(hook).not.toHaveBeenCalled();
    const toJSON = vi.fn();
    await expect(
      verifyGithubVaultBinding({ ...fixture(), toJSON }, hash())
    ).rejects.toThrow();
    expect(toJSON).not.toHaveBeenCalled();
  });
});
