import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ReceiptSplitDialog } from "./Ledger";

const line = {
  clientId: "line-1",
  selected: true,
  name: "收據辨識品項",
  merchantName: "範例商店",
  purchaseAmount: "880",
  currency: "TWD",
  purchaseDate: "2026-08-27",
  warrantyExpiryDate: "",
  categoryId: "1",
  status: "owned" as const,
  note: "",
  evidence: ["商品列"],
};

describe("ReceiptSplitDialog", () => {
  it("lets the user deselect an item and opt in to privately saving the receipt before batch creation", () => {
    const setLines = vi.fn();
    const setSaveReceipt = vi.fn();
    const onCreate = vi.fn();
    render(
      <ReceiptSplitDialog
        open
        onOpenChange={() => undefined}
        lines={[line, { ...line, clientId: "line-2", name: "第二件物品" }]}
        setLines={setLines}
        categories={[{ id: 1, name: "3C" }]}
        receiptSelected
        saveReceipt={false}
        setSaveReceipt={setSaveReceipt}
        onCreate={onCreate}
        isCreating={false}
      />
    );

    fireEvent.click(screen.getByLabelText("私密保存收據作為購買憑證"));
    fireEvent.click(screen.getByLabelText("選擇第 2 個收據品項"));
    fireEvent.click(screen.getByRole("button", { name: "確認建立 2 件物品" }));

    expect(setSaveReceipt).toHaveBeenCalledWith(true);
    expect(setLines).toHaveBeenCalledTimes(1);
    expect(onCreate).toHaveBeenCalledTimes(1);
  });
});
