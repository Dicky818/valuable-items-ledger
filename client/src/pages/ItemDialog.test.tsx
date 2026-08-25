import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React, { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ItemDialog } from "./Ledger";

function DialogHarness({ onSaved }: { onSaved: (values: { name: string; note: string }) => void }) {
  const [draft, setDraft] = useState({ name: "可能是手錶", purchaseAmount: "500", currency: "TWD", purchaseDate: "2026-08-25", warrantyExpiryDate: "", categoryId: "1", status: "owned" as "owned" | "sold" | "gifted" | "lost", note: "低信心建議" });
  return <ItemDialog open onOpenChange={() => undefined} draft={draft} setDraft={setDraft} categories={[{ id: 1, name: "手錶" }]} editingItem={null} photo={{ dataUrl: "data:image/webp;base64,AAAA" }} setPhoto={() => undefined} isAnalyzing={false} removeExistingPhoto={false} setRemoveExistingPhoto={() => undefined} onPhotoChange={() => undefined} isSubmitting={false} onSubmit={event => { event.preventDefault(); onSaved({ name: draft.name, note: draft.note }); }} />;
}

describe("ItemDialog manual confirmation", () => {
  it("submits the manually overridden values after a low-confidence suggestion", async () => {
    const onSaved = vi.fn();
    const user = userEvent.setup();
    render(<DialogHarness onSaved={onSaved} />);
    await user.clear(screen.getByLabelText("物品名稱"));
    await user.type(screen.getByLabelText("物品名稱"), "手動確認的旅行手錶");
    await user.clear(screen.getByLabelText("備註"));
    await user.type(screen.getByLabelText("備註"), "手動修正備註");
    await user.click(screen.getByRole("button", { name: "加入帳本" }));
    expect(onSaved).toHaveBeenCalledWith({ name: "手動確認的旅行手錶", note: "手動修正備註" });
  });
});
