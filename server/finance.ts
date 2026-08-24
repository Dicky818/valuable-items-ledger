import { and, desc, eq } from "drizzle-orm";
import { exchangeRates } from "../drizzle/schema";
import { getDb } from "./db";

type LedgerRecord = {
  item: {
    id: number;
    categoryId: number;
    currency: string;
    purchaseAmount: string;
    status: "owned" | "sold" | "gifted" | "lost";
  };
  categoryName: string;
};

export type RateSnapshot = {
  baseCurrency: string;
  quoteCurrency: string;
  rate: number;
  rateDate: string;
  fetchedAt: Date;
  provider: string;
  isStale: boolean;
};

function asIsoDate(value: Date) {
  return value.toISOString().slice(0, 10);
}

async function fetchFrankfurterRate(baseCurrency: string, quoteCurrency: string) {
  const url = new URL("https://api.frankfurter.dev/v1/latest");
  url.searchParams.set("base", baseCurrency);
  url.searchParams.set("symbols", quoteCurrency);
  const response = await fetch(url, { signal: AbortSignal.timeout(8_000) });
  if (!response.ok) throw new Error(`匯率服務暫時無法使用（${response.status}）。`);
  const data = (await response.json()) as { date?: string; rates?: Record<string, number> };
  const rate = data.rates?.[quoteCurrency];
  if (!data.date || !Number.isFinite(rate) || !rate || rate <= 0) {
    throw new Error(`找不到 ${baseCurrency} → ${quoteCurrency} 的匯率。`);
  }
  return { rate, rateDate: data.date };
}

export async function getExchangeRate(baseCurrency: string, quoteCurrency: string): Promise<RateSnapshot> {
  const base = baseCurrency.toUpperCase();
  const quote = quoteCurrency.toUpperCase();
  if (base === quote) {
    const now = new Date();
    return { baseCurrency: base, quoteCurrency: quote, rate: 1, rateDate: asIsoDate(now), fetchedAt: now, provider: "Identity", isStale: false };
  }
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const cached = (await db
    .select()
    .from(exchangeRates)
    .where(and(eq(exchangeRates.baseCurrency, base), eq(exchangeRates.quoteCurrency, quote)))
    .orderBy(desc(exchangeRates.fetchedAt))
    .limit(1))[0];
  const staleAfterMs = 24 * 60 * 60 * 1000;
  if (cached && Date.now() - cached.fetchedAt.getTime() < staleAfterMs) {
    return { baseCurrency: base, quoteCurrency: quote, rate: Number(cached.rate), rateDate: asIsoDate(cached.rateDate), fetchedAt: cached.fetchedAt, provider: cached.provider, isStale: false };
  }
  try {
    const fresh = await fetchFrankfurterRate(base, quote);
    const fetchedAt = new Date();
    await db.insert(exchangeRates).values({
      baseCurrency: base,
      quoteCurrency: quote,
      rate: String(fresh.rate),
      rateDate: new Date(`${fresh.rateDate}T00:00:00`),
      provider: "Frankfurter",
      fetchedAt,
    }).onDuplicateKeyUpdate({
      set: { rate: String(fresh.rate), provider: "Frankfurter", fetchedAt },
    });
    return { baseCurrency: base, quoteCurrency: quote, rate: fresh.rate, rateDate: fresh.rateDate, fetchedAt, provider: "Frankfurter", isStale: false };
  } catch (error) {
    if (cached) {
      return { baseCurrency: base, quoteCurrency: quote, rate: Number(cached.rate), rateDate: asIsoDate(cached.rateDate), fetchedAt: cached.fetchedAt, provider: cached.provider, isStale: true };
    }
    throw error;
  }
}

export async function buildConvertedAssetSummary(records: LedgerRecord[], preferredCurrency: string) {
  const baseCurrency = preferredCurrency.toUpperCase();
  const owned = records.filter(record => record.item.status === "owned");
  const currencies = Array.from(new Set(owned.map(record => record.item.currency.toUpperCase())));
  const snapshots = await Promise.all(
    currencies.map(async currency => {
      try { return { currency, snapshot: await getExchangeRate(currency, baseCurrency) }; }
      catch { return { currency, snapshot: null }; }
    }),
  );
  const rateMap = new Map(snapshots.map(entry => [entry.currency, entry.snapshot]));
  const unavailableCurrencies = snapshots.filter(entry => !entry.snapshot).map(entry => entry.currency);
  const categories = new Map<number, { categoryId: number; name: string; total: number; count: number }>();
  let total = 0;
  for (const record of owned) {
    const snapshot = rateMap.get(record.item.currency.toUpperCase());
    if (!snapshot) continue;
    const converted = Number(record.item.purchaseAmount) * snapshot.rate;
    total += converted;
    const category = categories.get(record.item.categoryId) ?? { categoryId: record.item.categoryId, name: record.categoryName, total: 0, count: 0 };
    category.total += converted;
    category.count += 1;
    categories.set(record.item.categoryId, category);
  }
  return {
    baseCurrency,
    total,
    categories: Array.from(categories.values()).sort((a, b) => b.total - a.total),
    rates: snapshots.filter((entry): entry is { currency: string; snapshot: RateSnapshot } => Boolean(entry.snapshot)).map(entry => entry.snapshot),
    unavailableCurrencies,
  };
}
