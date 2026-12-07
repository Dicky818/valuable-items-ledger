import { describe, expect, it } from "vitest";
import { offlineStoreFor } from "./offlineLedger";
describe("offline owner partitions", () => {
  it("never uses the legacy unowned store and separates both tables by signed-in owner", () => {
    const a = offlineStoreFor(41),
      b = offlineStoreFor(42);
    expect(a).toBe(offlineStoreFor(41));
    expect(a.name).not.toBe("cherish-ledger-offline");
    expect(a.name).not.toBe(b.name);
    expect(a.pendingItems.db).not.toBe(b.pendingItems.db);
    expect(a.cache.db).not.toBe(b.cache.db);
  });
  it("refuses to open a store with an anonymous or invalid owner", () => {
    for (const id of [0, -1, NaN, 1.5])
      expect(() => offlineStoreFor(id)).toThrow();
  });
});
