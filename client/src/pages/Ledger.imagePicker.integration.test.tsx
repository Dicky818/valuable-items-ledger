// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import Ledger from "./Ledger";

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", ResizeObserverMock);

const mocks = vi.hoisted(() => ({
  analyzePhoto: vi.fn(),
  analyzeReceipt: vi.fn(),
  categories: [{ id: 1, name: "手錶" }],
  items: [] as unknown[],
  histories: [] as unknown[],
  preferences: { preferredCurrency: "TWD", warrantyReminderDays: 30 },
}));

const mutation = (mutateAsync = vi.fn()) => ({ mutateAsync, isPending: false });
const invalidate = vi.fn();

vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ ledger: { items: { list: { invalidate }, dashboard: { invalidate }, receipt: { history: { invalidate } } } } }),
    ledger: {
      categories: { list: { useQuery: () => ({ data: mocks.categories }) }, create: { useMutation: () => mutation() }, delete: { useMutation: () => mutation() }, update: { useMutation: () => mutation() } },
      preferences: { get: { useQuery: () => ({ data: mocks.preferences }) }, update: { useMutation: () => mutation() } },
      items: {
        list: { useQuery: () => ({ data: mocks.items }) },
        dashboard: { useQuery: () => ({ data: undefined }) },
        create: { useMutation: () => mutation() }, createFromReceipt: { useMutation: () => mutation() }, update: { useMutation: () => mutation() },
        delete: { useMutation: () => mutation() }, restore: { useMutation: () => mutation() }, bulkUpdate: { useMutation: () => mutation() }, importRows: { useMutation: () => mutation() },
        analyzePhoto: { useMutation: () => mutation(mocks.analyzePhoto) }, analyzeReceipt: { useMutation: () => mutation(mocks.analyzeReceipt) },
        receipt: { get: { useQuery: () => ({ data: undefined }) }, remove: { useMutation: () => mutation() }, history: { useQuery: () => ({ data: mocks.histories }) }, reanalyze: { useMutation: () => mutation() } },
        receiptHistory: { useQuery: () => ({ data: mocks.histories }) },
      },
    },
  },
}));

vi.mock("@/contexts/ThemeContext", () => ({ useTheme: () => ({ theme: "light", toggleTheme: vi.fn() }) }));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 1, name: "測試使用者" } }) }));
vi.mock("@/lib/offlineLedger", () => ({
  ledgerOfflineDb: { pendingItems: { orderBy: () => ({ toArray: async () => [] }), delete: async () => undefined }, cache: { get: async () => undefined, put: async () => undefined } },
}));

class SafariImageMock {
  naturalWidth = 1200;
  naturalHeight = 800;
  onload: (() => void) | null = null;
  set src(_: string) { queueMicrotask(() => this.onload?.()); }
}
class SafariFileReaderMock {
  result: string | null = null;
  onload: (() => void) | null = null;
  readAsDataURL() { this.result = "data:image/png;base64,UE5H"; queueMicrotask(() => this.onload?.()); }
}

function setupSafariCanvas() {
  vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new Error("HEIC decoder unavailable")));
  vi.stubGlobal("Image", SafariImageMock);
  vi.stubGlobal("FileReader", SafariFileReaderMock);
  vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:safari-heic"), revokeObjectURL: vi.fn() });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(callback => callback(new Blob(["png"], { type: "image/png" })));
}

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Ledger iOS image picker handlers", () => {
  it("sends Safari PNG-normalized photo and receipt files to their analysis mutations and prefills the form", async () => {
    setupSafariCanvas();
    mocks.analyzePhoto.mockResolvedValue({ name: "手錶", categoryName: "手錶", brand: null, model: null, purchaseAmount: 1000, currency: "HKD", purchaseDate: "2026-08-24", warrantyExpiryDate: null, note: null, confidence: "high", evidence: [] });
    mocks.analyzeReceipt.mockResolvedValue({ merchantName: "範例商家", purchaseAmount: 1300, currency: "HKD", purchaseDate: "2026-08-24", lineItems: [], fieldConfidence: { merchantName: "high", purchaseAmount: "high", currency: "high", purchaseDate: "high" }, confidence: "high", evidence: [], historyId: null });
    const user = userEvent.setup();
    render(<Ledger />);
    await user.click(await screen.findByRole("button", { name: /新增物品/ }));
    const photo = new File(["heic"], "IMG_4821.HEIC", { type: "" });
    await user.upload(screen.getByLabelText("拍照或選擇物品照片並預填資料"), photo);
    await waitFor(() => expect(mocks.analyzePhoto).toHaveBeenCalledWith({ image: { contentType: "image/png", dataUrl: "data:image/png;base64,UE5H" } }));
    expect((screen.getByLabelText("物品名稱") as HTMLInputElement).value).toBe("手錶");

    const receipt = new File(["heif"], "receipt.HEIF", { type: "" });
    await user.upload(screen.getByLabelText("拍攝或選擇收據，擷取商家、總額與明細品項"), receipt);
    await waitFor(() => expect(mocks.analyzeReceipt).toHaveBeenCalledWith({ image: { contentType: "image/png", dataUrl: "data:image/png;base64,UE5H" }, saveHistory: false }));
    expect((screen.getByLabelText("商家名稱（選填）") as HTMLInputElement).value).toBe("範例商家");
  });
});
