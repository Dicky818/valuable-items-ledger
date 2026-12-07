import Dexie, { type Table } from "dexie";

export type LedgerStatus = "owned" | "sold" | "gifted" | "lost";

export type OfflineItem = {
  id?: number;
  clientId: string;
  values: {
    name: string;
    merchantName?: string | null;
    purchaseAmount: number;
    currency: string;
    purchaseDate: string;
    warrantyExpiryDate?: string | null;
    categoryId: number;
    status: LedgerStatus;
    note?: string | null;
    customFields?: Record<string, string>;
  };
  image?: {
    dataUrl: string;
    contentType: "image/jpeg" | "image/png" | "image/webp";
  } | null;
  createdAt: number;
};

type CachedItems = { key: string; value: unknown; updatedAt: number };

class LedgerOfflineDatabase extends Dexie {
  pendingItems!: Table<OfflineItem>;
  cache!: Table<CachedItems>;

  constructor(ownerId: number) {
    super(`cherish-ledger-owner-${ownerId}`);
    this.version(1).stores({
      pendingItems: "++id, clientId, createdAt",
      cache: "&key, updatedAt",
    });
  }
}

// Legacy unowned records are deliberately not read, deleted or assigned on login.
const stores = new Map<number, LedgerOfflineDatabase>();
export function offlineStoreFor(ownerId: number) {
  if (!Number.isSafeInteger(ownerId) || ownerId < 1)
    throw new Error("必須先登入帳本");
  let store = stores.get(ownerId);
  if (!store) {
    store = new LedgerOfflineDatabase(ownerId);
    stores.set(ownerId, store);
  }
  return store;
}
