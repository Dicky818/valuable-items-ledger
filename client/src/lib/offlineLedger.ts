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
  image?: { dataUrl: string; contentType: "image/jpeg" | "image/png" | "image/webp" } | null;
  createdAt: number;
};

type CachedItems = { key: string; value: unknown; updatedAt: number };

class LedgerOfflineDatabase extends Dexie {
  pendingItems!: Table<OfflineItem>;
  cache!: Table<CachedItems>;

  constructor() {
    super("cherish-ledger-offline");
    this.version(1).stores({
      pendingItems: "++id, clientId, createdAt",
      cache: "&key, updatedAt",
    });
  }
}

export const ledgerOfflineDb = new LedgerOfflineDatabase();
