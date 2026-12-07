// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LedgerWorkspace } from "./Ledger";
vi.mock("@/lib/ledgerClient", () => ({ trpcClient: {} }));

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", ResizeObserverMock);

const mocks = vi.hoisted(() => ({
  batch: vi.fn(),
  create: vi.fn(),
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
    useUtils: () => ({
      ledger: {
        items: {
          list: { invalidate },
          dashboard: { invalidate },
          receipt: { history: { invalidate } },
        },
      },
    }),
    ledger: {
      categories: {
        list: { useQuery: () => ({ data: mocks.categories }) },
        create: { useMutation: () => mutation() },
        delete: { useMutation: () => mutation() },
        update: { useMutation: () => mutation() },
      },
      preferences: {
        get: { useQuery: () => ({ data: mocks.preferences }) },
        update: { useMutation: () => mutation() },
      },
      items: {
        list: { useQuery: () => ({ data: mocks.items }) },
        dashboard: { useQuery: () => ({ data: undefined }) },
        create: { useMutation: () => mutation(mocks.create) },
        createFromReceipt: { useMutation: () => mutation(mocks.batch) },
        update: { useMutation: () => mutation() },
        delete: { useMutation: () => mutation() },
        restore: { useMutation: () => mutation() },
        bulkUpdate: { useMutation: () => mutation() },
        importRows: { useMutation: () => mutation() },
        analyzePhoto: { useMutation: () => mutation(mocks.analyzePhoto) },
        analyzeReceipt: { useMutation: () => mutation(mocks.analyzeReceipt) },
        receipt: {
          get: { useQuery: () => ({ data: undefined }) },
          remove: { useMutation: () => mutation() },
          history: { useQuery: () => ({ data: mocks.histories }) },
          reanalyze: { useMutation: () => mutation() },
        },
        receiptHistory: { useQuery: () => ({ data: mocks.histories }) },
      },
    },
  },
}));

vi.mock("@/contexts/ThemeContext", () => ({
  useTheme: () => ({ theme: "light", toggleTheme: vi.fn() }),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: 1, name: "測試使用者" } }),
}));
vi.mock("@/lib/offlineLedger", () => ({
  offlineStoreFor: () => offlineMock,
}));
const offlineMock = {
  pendingItems: {
    orderBy: () => ({ toArray: async () => [] }),
    delete: async () => undefined,
  },
  cache: { get: async () => undefined, put: async () => undefined },
};

class SafariImageMock {
  naturalWidth = 1200;
  naturalHeight = 800;
  onload: (() => void) | null = null;
  set src(_: string) {
    queueMicrotask(() => this.onload?.());
  }
}
class SafariFileReaderMock {
  result: string | null = null;
  onload: (() => void) | null = null;
  readAsDataURL() {
    this.result = "data:image/png;base64,UE5H";
    queueMicrotask(() => this.onload?.());
  }
}

function setupSafariCanvas() {
  vi.stubGlobal("ResizeObserver", ResizeObserverMock);
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn().mockRejectedValue(new Error("HEIC decoder unavailable"))
  );
  vi.stubGlobal("Image", SafariImageMock);
  vi.stubGlobal("FileReader", SafariFileReaderMock);
  vi.stubGlobal("URL", {
    createObjectURL: vi.fn(() => "blob:safari-heic"),
    revokeObjectURL: vi.fn(),
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(callback =>
    callback(new Blob(["png"], { type: "image/png" }))
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Ledger iOS image picker handlers", () => {
  it("sends Safari PNG-normalized photo and receipt files to their analysis mutations and prefills the form", async () => {
    setupSafariCanvas();
    mocks.analyzePhoto.mockResolvedValue({
      name: "手錶",
      categoryName: "手錶",
      brand: null,
      model: null,
      purchaseAmount: 1000,
      currency: "HKD",
      purchaseDate: "2026-08-24",
      warrantyExpiryDate: null,
      note: null,
      confidence: "high",
      evidence: [],
    });
    mocks.analyzeReceipt.mockResolvedValue({
      merchantName: "範例商家",
      purchaseAmount: 1300,
      currency: "HKD",
      purchaseDate: "2026-08-24",
      lineItems: [],
      fieldConfidence: {
        merchantName: "high",
        purchaseAmount: "high",
        currency: "high",
        purchaseDate: "high",
      },
      confidence: "high",
      evidence: [],
      historyId: null,
    });
    const user = userEvent.setup();
    render(<LedgerWorkspace ownerId={1} />);
    await user.click(await screen.findByRole("button", { name: /新增物品/ }));
    const photo = new File(["heic"], "IMG_4821.HEIC", { type: "" });
    await user.upload(
      screen.getByLabelText("拍照或選擇物品照片並預填資料"),
      photo
    );
    await waitFor(() =>
      expect(mocks.analyzePhoto).toHaveBeenCalledWith({
        image: {
          contentType: "image/png",
          dataUrl: "data:image/png;base64,UE5H",
        },
      })
    );
    expect((screen.getByLabelText("物品名稱") as HTMLInputElement).value).toBe(
      "手錶"
    );

    const receipt = new File(["heif"], "receipt.HEIF", { type: "" });
    await user.upload(
      screen.getByLabelText("拍攝或選擇收據，擷取商家、總額與明細品項"),
      receipt
    );
    await waitFor(() =>
      expect(mocks.analyzeReceipt).toHaveBeenCalledWith({
        image: {
          contentType: "image/png",
          dataUrl: "data:image/png;base64,UE5H",
        },
        saveHistory: false,
      })
    );
    expect(
      (screen.getByLabelText("商家名稱（選填）") as HTMLInputElement).value
    ).toBe("範例商家");
  });
});

const receiptPicker = () =>
  screen.getByLabelText("拍攝或選擇收據，擷取商家、總額與明細品項");
const doc = (merchantName: string, lines = true) => ({
  merchantName,
  purchaseAmount: 240,
  currency: "HKD",
  purchaseDate: "2026-01-02",
  lineItems: lines
    ? ["原子筆", "筆袋"].map(name => ({
        name,
        purchaseAmount: 120,
        evidence: [],
        fieldConfidence: { name: "high", purchaseAmount: "high" },
      }))
    : [],
  fieldConfidence: {
    merchantName: "high",
    purchaseAmount: "low",
    currency: "high",
    purchaseDate: "high",
  },
  confidence: "high",
  evidence: [],
});
async function start() {
  setupSafariCanvas();
  const u = userEvent.setup();
  render(<LedgerWorkspace ownerId={1} />);
  await u.click(screen.getByRole("button", { name: /新增物品/ }));
  return u;
}
function file(n: string) {
  return new File(["imaginary"], `${n}.HEIC`, { type: "" });
}
describe("receipt review workflow", () => {
  it.each(["empty", "failure", "offline"])(
    "invalidates A's results and preserves manual input when B is %s",
    async kind => {
      const u = await start();
      mocks.analyzeReceipt.mockResolvedValueOnce(doc("A商店"));
      await u.upload(receiptPicker(), file("A"));
      await screen.findByRole("button", { name: "檢視並拆分 2 個品項" });
      const merchant = screen.getByLabelText(
        "商家名稱（選填）"
      ) as HTMLInputElement;
      await u.clear(merchant);
      await u.type(merchant, "手填商家");
      if (kind === "offline") {
        vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
        act(() => window.dispatchEvent(new Event("offline")));
      } else if (kind === "failure")
        mocks.analyzeReceipt.mockRejectedValueOnce(
          new Error("fixture failure")
        );
      else
        mocks.analyzeReceipt.mockResolvedValueOnce({
          ...doc("B商店", false),
          currency: null,
          purchaseDate: null,
        });
      await u.upload(receiptPicker(), file("B"));
      await screen
        .findByText(
          kind === "offline"
            ? "收據尚未辨識：目前離線"
            : kind === "failure"
              ? "未能辨識這張收據"
              : "未辨識，沿用表單值",
          { exact: true }
        )
        .catch(async () => {
          if (kind !== "empty") throw Error("missing correct status");
          expect(screen.getAllByText("未辨識，沿用表單值").length).toBe(2);
        });
      expect(merchant.value).toBe("手填商家");
      expect(screen.queryByRole("button", { name: /檢視並拆分/ })).toBeNull();
      if (kind !== "empty")
        expect(screen.queryByText("已預填收據資料。")).toBeNull();
      expect(mocks.create).not.toHaveBeenCalled();
      expect(mocks.batch).not.toHaveBeenCalled();
      if (kind === "failure") {
        mocks.analyzeReceipt.mockResolvedValueOnce(doc("B商店", false));
        await u.click(screen.getByRole("button", { name: "重試這張" }));
        await screen.findByText("已預填收據資料。");
        expect(mocks.analyzeReceipt).toHaveBeenCalledTimes(3);
      }
    }
  );
  it("ignores a late A response after B and jumps to the unresolved field", async () => {
    const u = await start();
    let resolve!: (r: unknown) => void;
    mocks.analyzeReceipt
      .mockReturnValueOnce(new Promise(r => (resolve = r)))
      .mockResolvedValueOnce(doc("B商店", false));
    await u.upload(receiptPicker(), file("A"));
    await waitFor(() => expect(mocks.analyzeReceipt).toHaveBeenCalledTimes(1));
    await u.upload(receiptPicker(), file("B"));
    await screen.findByText("已預填收據資料。");
    await act(async () => resolve(doc("A商店")));
    expect(
      (screen.getByLabelText("商家名稱（選填）") as HTMLInputElement).value
    ).toBe("B商店");
    expect(screen.queryByRole("button", { name: /檢視並拆分/ })).toBeNull();
    await u.click(screen.getByRole("button", { name: /前往核對/ }));
    expect(document.activeElement?.getAttribute("data-field")).toBe(
      "purchaseAmount"
    );
  });
  it("applies shared corrections, submits only selected lines and closes both forms", async () => {
    const u = await start();
    mocks.analyzeReceipt.mockResolvedValueOnce(doc("A商店"));
    mocks.batch.mockResolvedValueOnce({ created: 1, receiptSaved: false });
    await u.upload(receiptPicker(), file("A"));
    await u.click(await screen.findByRole("button", { name: /檢視並拆分/ }));
    const cur = screen.getByLabelText("幣別");
    await u.clear(cur);
    await u.type(cur, "USD");
    const date = screen.getByLabelText("購買日期");
    await u.clear(date);
    await u.type(date, "2025-01-05");
    await u.click(screen.getByLabelText("選擇第 2 個收據品項"));
    await u.click(screen.getByRole("button", { name: "確認建立 1 件物品" }));
    expect(mocks.batch).toHaveBeenCalledTimes(1);
    expect(mocks.batch.mock.calls[0][0].items).toEqual([
      expect.objectContaining({
        name: "原子筆",
        currency: "USD",
        purchaseDate: "2025-01-05",
      }),
    ]);
    expect(mocks.batch.mock.calls[0][0].receipt).toBe(null);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
