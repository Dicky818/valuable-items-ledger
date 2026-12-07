import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { cleanup } from "@testing-library/react";
import React, { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ItemDialog } from "./Ledger";

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}

vi.stubGlobal("ResizeObserver", ResizeObserverMock);
afterEach(cleanup);

function DialogHarness({
  onSaved,
}: {
  onSaved: (values: { name: string; merchantName: string; purchaseAmount: string; purchaseDate: string; note: string }) => void;
}) {
  const [draft, setDraft] = useState({
    name: "可能是手錶",
    merchantName: "收據建議商家",
    purchaseAmount: "500",
    currency: "TWD",
    purchaseDate: "2026-08-25",
    warrantyExpiryDate: "",
    categoryId: "1",
    status: "owned" as "owned" | "sold" | "gifted" | "lost",
    note: "低信心建議",
  });
  return (
    <ItemDialog
      open
      onOpenChange={() => undefined}
      draft={draft}
      setDraft={setDraft}
      categories={[{ id: 1, name: "手錶" }]}
      editingItem={null}
      photo={{ dataUrl: "data:image/webp;base64,AAAA" }}
      setPhoto={() => undefined}
      isAnalyzing={false}
      isAnalyzingReceipt={false}
      removeExistingPhoto={false}
      setRemoveExistingPhoto={() => undefined}
      onPhotoChange={() => undefined}
      onReceiptChange={() => undefined}
      isSubmitting={false}
      onSubmit={event => {
        event.preventDefault();
        onSaved({ name: draft.name, merchantName: draft.merchantName, purchaseAmount: draft.purchaseAmount, purchaseDate: draft.purchaseDate, note: draft.note });
      }}
    />
  );
}

describe("ItemDialog manual confirmation", () => {
  it("highlights low-confidence receipt fields until the user marks them reviewed", async () => {
    const onReviewed = vi.fn();
    const view = render(
      <ItemDialog
        open
        onOpenChange={() => undefined}
        draft={{ name: "收據物品", merchantName: "可能的商家", purchaseAmount: "800", currency: "TWD", purchaseDate: "2026-08-24", warrantyExpiryDate: "", categoryId: "1", status: "owned", note: "" }}
        setDraft={() => undefined}
        categories={[{ id: 1, name: "3C" }]}
        editingItem={null}
        photo={null}
        setPhoto={() => undefined}
        isAnalyzing={false}
        isAnalyzingReceipt={false}
        receiptReviewFields={["merchantName"]}
        onReceiptFieldReviewed={onReviewed}
        removeExistingPhoto={false}
        setRemoveExistingPhoto={() => undefined}
        onPhotoChange={() => undefined}
        onReceiptChange={() => undefined}
        onSubmit={event => event.preventDefault()}
        isSubmitting={false}
      />
    );
    expect(view.getByText("低信心，請核對")).toBeTruthy();
    await userEvent.setup().type(view.getByRole("textbox", { name: /商家名稱/ }), " ");
    expect(onReviewed).toHaveBeenCalledWith("merchantName");
  });

  it("allows users to add a named custom field and its value", async () => {
    const onSaved = vi.fn();
    const user = userEvent.setup();
    const view = render(<DialogHarness onSaved={onSaved} />);
    await user.click(view.getByText(/更多資料（保固/));
    await user.click(view.getByRole("button", { name: "新增自訂欄位" }));
    const nameInput = view.getByLabelText("自訂欄位名稱");
    await user.clear(nameInput);
    await user.type(nameInput, "序號");
    await user.type(view.getByRole("textbox", { name: /序號 的內容/ }), "SN-2026-001");
    expect((view.getByRole("textbox", { name: /序號 的內容/ }) as HTMLInputElement).value).toBe("SN-2026-001");
  });

  it("submits the manually overridden values after a low-confidence suggestion", async () => {
    const onSaved = vi.fn();
    const user = userEvent.setup();
    render(<DialogHarness onSaved={onSaved} />);
    await user.clear(screen.getByLabelText("物品名稱"));
    await user.type(screen.getByLabelText("物品名稱"), "手動確認的旅行手錶");
    await user.clear(screen.getByLabelText("商家名稱（選填）"));
    await user.type(screen.getByLabelText("商家名稱（選填）"), "手動確認商家");
    await user.clear(screen.getByLabelText("購買金額"));
    await user.type(screen.getByLabelText("購買金額"), "1388");
    await user.clear(screen.getByLabelText("購買日期"));
    await user.type(screen.getByLabelText("購買日期"), "2025-01-10");
    await user.click(screen.getByText(/更多資料（保固/));
    await user.clear(screen.getByLabelText("備註"));
    await user.type(screen.getByLabelText("備註"), "手動修正備註");
    await user.click(screen.getByRole("button", { name: "加入帳本" }));
    expect(onSaved).toHaveBeenCalledWith({
      name: "手動確認的旅行手錶",
      merchantName: "手動確認商家",
      purchaseAmount: "1388",
      purchaseDate: "2025-01-10",
      note: "手動修正備註",
    });
  });

  it("keeps prefilled receipt values visible and offers an explicit split-review action", async () => {
    const onReviewReceiptItems = vi.fn();
    const user = userEvent.setup();
    const draft = {
      name: "收據預填物品",
      merchantName: "範例商店",
      purchaseAmount: "1388",
      currency: "HKD",
      purchaseDate: "2026-08-24",
      warrantyExpiryDate: "",
      categoryId: "1",
      status: "owned" as const,
      note: "",
    };
    const view = render(
      <ItemDialog
        open
        onOpenChange={() => undefined}
        draft={draft}
        setDraft={() => undefined}
        categories={[{ id: 1, name: "3C" }]}
        editingItem={null}
        photo={null}
        setPhoto={() => undefined}
        isAnalyzing={false}
        isAnalyzingReceipt={false}
        receiptSelected receiptPhase="success"
        receiptLineCount={2}
        saveReceipt={false}
        setSaveReceipt={() => undefined}
        removeExistingPhoto={false}
        setRemoveExistingPhoto={() => undefined}
        onPhotoChange={() => undefined}
        onReceiptChange={() => undefined}
        onReviewReceiptItems={onReviewReceiptItems}
        onSubmit={event => event.preventDefault()}
        isSubmitting={false}
      />
    );

    expect(view.getByRole("status").textContent).toContain("已預填收據資料");
    expect((view.getByLabelText("商家名稱（選填）") as HTMLInputElement).value).toBe("範例商店");
    expect((view.getByLabelText("購買金額") as HTMLInputElement).value).toBe("1388");
    expect((view.getByLabelText("購買日期") as HTMLInputElement).value).toBe("2026-08-24");
    await user.click(view.getByRole("button", { name: "檢視並拆分 2 個品項" }));
    expect(onReviewReceiptItems).toHaveBeenCalledOnce();
  });

  it("forwards an iOS-style HEIC file with an empty MIME type from both image pickers", async () => {
    const onPhotoChange = vi.fn();
    const onReceiptChange = vi.fn();
    const user = userEvent.setup();
    const view = render(
      <ItemDialog
        open
        onOpenChange={() => undefined}
        draft={{ name: "測試物品", merchantName: "", purchaseAmount: "100", currency: "TWD", purchaseDate: "2026-08-24", warrantyExpiryDate: "", categoryId: "1", status: "owned", note: "" }}
        setDraft={() => undefined}
        categories={[{ id: 1, name: "3C" }]}
        editingItem={null}
        photo={null}
        setPhoto={() => undefined}
        isAnalyzing={false}
        isAnalyzingReceipt={false}
        removeExistingPhoto={false}
        setRemoveExistingPhoto={() => undefined}
        onPhotoChange={onPhotoChange}
        onReceiptChange={onReceiptChange}
        onSubmit={event => event.preventDefault()}
        isSubmitting={false}
      />,
    );
    const heic = new File(["test"], "IMG_4821.HEIC", { type: "" });
    await user.upload(view.getByLabelText("拍照或選擇物品照片並預填資料"), heic);
    await user.upload(view.getByLabelText("拍攝或選擇收據，擷取商家、總額與明細品項"), heic);
    expect(onPhotoChange).toHaveBeenCalledOnce();
    expect(onReceiptChange).toHaveBeenCalledOnce();
    expect(onPhotoChange.mock.calls[0][0].target.files?.[0].name).toBe("IMG_4821.HEIC");
    expect(onReceiptChange.mock.calls[0][0].target.files?.[0].type).toBe("");
  });
});
