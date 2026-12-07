// @vitest-environment jsdom
import { createHash, webcrypto } from "node:crypto";
import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Router } from "wouter";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import GitHubVault from "./GitHubVault";
import { GithubVaultError } from "@/lib/githubVaultTransport";
import type { GithubVaultDocument } from "@/lib/githubVaultOAuthSchema";
const harness = vi.hoisted(() => ({
  connected: true,
  trusted: true,
  token: "synthetic-user-token" as string | undefined,
  read: vi.fn(),
  write: vi.fn(),
  dispose: vi.fn(),
  login: vi.fn(),
  clear: vi.fn(),
  listeners: new Set<() => void>(),
  bindingHash: "",
}));
vi.mock("@/lib/githubVaultOAuth", () => ({
  githubVaultConfig: () =>
    harness.connected
      ? {
          clientId: "Iv1.synthetic",
          brokerOrigin: "https://broker.example.com",
          bindingHash: harness.bindingHash,
        }
      : undefined,
  isTrustedGithubPagesLocation: () => harness.trusted,
  getGithubVaultAccessToken: () => harness.token,
  clearGithubVaultSession: () => {
    harness.clear();
    harness.token = undefined;
    harness.listeners.forEach(listener => listener());
  },
  onGithubVaultSessionCleared: (listener: () => void) => {
    harness.listeners.add(listener);
    return () => harness.listeners.delete(listener);
  },
  startGithubVaultLogin: harness.login,
  GITHUB_VAULT_REPOSITORY_URL:
    "https://github.com/Dicky818/valuable-items-ledger-data",
}));
vi.mock("@/lib/githubVaultTransport", async original => {
  const real = await original<typeof import("@/lib/githubVaultTransport")>();
  return {
    ...real,
    createGithubVaultTransport: () => ({
      readLedger: harness.read,
      writeLedger: harness.write,
      dispose: harness.dispose,
    }),
  };
});
const stamp = "2026-01-01T00:00:00Z";
function fixture(): GithubVaultDocument {
  const item = {
    id: 2,
    userId: 1,
    categoryId: 1,
    name: "Synthetic camera",
    merchantName: null,
    purchaseAmount: "123.45",
    currency: "TWD",
    purchaseDate: "2026-01-01",
    warrantyExpiryDate: null,
    status: "owned" as const,
    note: "Preserve private note",
    customFields: { serial: "synthetic" },
    imageKey: null,
    imageUrl: null,
    receiptDocumentId: null,
    deletedAt: null,
    createdAt: stamp,
    updatedAt: stamp,
  };
  return {
    format: "valuable-items-ledger-vault",
    version: 1,
    ledgerId: "11111111-1111-4111-8111-111111111111",
    ownerId: 1,
    tables: {
      users: [
        {
          id: 1,
          name: null,
          email: null,
          role: "user",
          preferredCurrency: "TWD",
          warrantyReminderDays: 30,
          createdAt: stamp,
          updatedAt: stamp,
          lastSignedIn: stamp,
        },
      ],
      categories: [
        {
          id: 1,
          userId: null,
          ownerKey: 0,
          name: "攝影",
          isSystem: 1,
          sortOrder: 0,
          createdAt: stamp,
          updatedAt: stamp,
        },
      ],
      receiptDocuments: [],
      receiptAnalysisHistory: [],
      items: [
        item,
        { ...item, id: 3, name: "Synthetic trash", deletedAt: stamp },
      ],
      exchangeRates: [],
      itemPhotos: [],
    },
  };
}
function mount() {
  return render(
    <Router base="/valuable-items-ledger">
      <GitHubVault />
    </Router>
  );
}
beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("crypto", webcrypto);
  window.history.replaceState(null, "", "/valuable-items-ledger/private/");
  harness.connected = true;
  harness.trusted = true;
  harness.token = "synthetic-user-token";
  harness.bindingHash = createHash("sha256")
    .update("ledger-binding-v1:11111111-1111-4111-8111-111111111111:1", "utf8")
    .digest("hex");
  harness.listeners.clear();
  harness.read
    .mockReset()
    .mockResolvedValue({ value: fixture(), sha: "a".repeat(40) });
  harness.write.mockReset().mockResolvedValue({ sha: "b".repeat(40) });
  harness.login.mockReset();
  harness.dispose.mockReset();
  harness.clear.mockReset();
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("opt-in private vault screen (synthetic fixtures only)", () => {
  it.each(["unconfigured", "untrusted"])(
    "is explicit about %s state and sends no request",
    async state => {
      harness.token = undefined;
      if (state === "unconfigured") harness.connected = false;
      else harness.trusted = false;
      mount();
      expect(
        screen.getByRole("heading", { name: "尚未連接私密帳本" })
      ).toBeTruthy();
      expect(
        screen
          .getByRole("link", { name: "在 GitHub 開啟私密儲存庫" })
          .getAttribute("href")
      ).toBe("https://github.com/Dicky818/valuable-items-ledger-data");
      expect(screen.queryByRole("table")).toBeNull();
      expect(screen.queryByRole("button", { name: /安全登入/ })).toBeNull();
      expect(harness.read).not.toHaveBeenCalled();
      expect(harness.write).not.toHaveBeenCalled();
      expect(document.querySelector('input[type="password"]')).toBeNull();
    }
  );
  it("does not read before GitHub App login or ask for a credential", async () => {
    harness.token = undefined;
    mount();
    await userEvent.click(
      screen.getByRole("button", { name: "使用 GitHub App 安全登入" })
    );
    expect(harness.login).toHaveBeenCalledOnce();
    expect(harness.read).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });
  it("reads only the existing vault and shows active/trash counts, date, original currency, name, category", async () => {
    mount();
    await screen.findByText("Synthetic camera");
    expect(screen.getByRole("button", { name: "物品清單（1）" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "回收桶（1）" })).toBeTruthy();
    expect(screen.getByText("2026-01-01")).toBeTruthy();
    expect(screen.getByText("TWD 123.45")).toBeTruthy();
    expect(screen.getByText("攝影")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "回收桶（1）" }));
    expect(screen.getByText("Synthetic trash")).toBeTruthy();
    expect(screen.queryByText("Synthetic camera")).toBeNull();
    expect(harness.read).toHaveBeenCalledOnce();
    expect(harness.write).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });
  it("edits only requested fields with loaded SHA and preserves notes/current columns", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByText("Synthetic camera");
    await user.click(screen.getByRole("button", { name: "編輯" }));
    await user.clear(screen.getByLabelText("名稱"));
    await user.type(screen.getByLabelText("名稱"), "Edited camera");
    await user.click(screen.getByRole("button", { name: "儲存至私密帳本" }));
    await screen.findByText("Edited camera");
    const [saved, sha] = harness.write.mock.calls[0];
    expect(sha).toBe("a".repeat(40));
    expect(saved.tables.items[0].note).toBe("Preserve private note");
    expect(saved.tables.items[0].customFields).toEqual({ serial: "synthetic" });
    expect(saved.tables.items[1]).toEqual(fixture().tables.items[1]);
  });
  it("adds an explicit new item through complete schema validation and existing SHA", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByText("Synthetic camera");
    await user.click(screen.getByRole("button", { name: "新增私人物品" }));
    await user.type(screen.getByLabelText("名稱"), "New synthetic item");
    await user.type(screen.getByLabelText("購入金額（小數兩位）"), "12.34");
    // Setting the ISO date avoids locale-specific date picker keyboard behavior.
    fireEvent.change(screen.getByLabelText("購入日期"), {
      target: { value: "2026-12-01" },
    });
    await user.click(screen.getByRole("button", { name: "儲存至私密帳本" }));
    await waitFor(() => expect(harness.write).toHaveBeenCalledOnce());
    expect(harness.write.mock.calls[0][1]).toBe("a".repeat(40));
    expect(harness.write.mock.calls[0][0].tables.items).toHaveLength(3);
  });
  it("soft deletes then restores with updated SHA, without erasing attachments/current fields", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    mount();
    await screen.findByText("Synthetic camera");
    await user.click(screen.getByRole("button", { name: "移至回收桶" }));
    await screen.findByRole("button", { name: "回收桶（2）" });
    expect(
      harness.write.mock.calls[0][0].tables.items[0].deletedAt
    ).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "回收桶（2）" }));
    await user.click(screen.getAllByRole("button", { name: "還原" })[0]);
    await screen.findByRole("button", { name: "回收桶（1）" });
    expect(harness.write.mock.calls[1][1]).toBe("b".repeat(40));
    expect(harness.write.mock.calls[1][0].tables.items[0].deletedAt).toBeNull();
    vi.restoreAllMocks();
  });
  it("never invents an empty vault on read, privacy or schema errors", async () => {
    harness.read.mockResolvedValue({
      value: { wrong: "shape" },
      sha: "a".repeat(40),
    });
    mount();
    await screen.findByRole("alert");
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText(/未顯示空白清單/)).toBeTruthy();
    expect(harness.write).not.toHaveBeenCalled();
  });
  it("blocks another save after conflict until an explicit fresh read; no retry or null-SHA create", async () => {
    const user = userEvent.setup();
    harness.write.mockRejectedValue(new GithubVaultError("conflict"));
    mount();
    await screen.findByText("Synthetic camera");
    await user.click(screen.getByRole("button", { name: "回收桶（1）" }));
    await user.click(screen.getByRole("button", { name: "還原" }));
    await screen.findByRole("alert");
    expect(harness.write).toHaveBeenCalledOnce();
    expect(
      (screen.getByRole("button", { name: "還原" }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
    await user.click(screen.getByRole("button", { name: "重新讀取遠端帳本" }));
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "還原" }) as HTMLButtonElement)
          .disabled
      ).toBe(false)
    );
    expect(harness.read).toHaveBeenCalledTimes(2);
    expect(harness.write).toHaveBeenCalledOnce();
  });
  it("logout disposes transport and removes loaded records and unsaved editor values", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByText("Synthetic camera");
    await user.click(screen.getByRole("button", { name: "編輯" }));
    await user.click(screen.getByRole("button", { name: "登出並清除資料" }));
    expect(harness.token).toBeUndefined();
    expect(harness.dispose).toHaveBeenCalledOnce();
    expect(screen.queryByText("Synthetic camera")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(
      screen.getByRole("button", { name: "使用 GitHub App 安全登入" })
    ).toBeTruthy();
  });
  it("leaving the private route ends authorization and disposes all outstanding work", async () => {
    const view = mount();
    await screen.findByText("Synthetic camera");
    view.unmount();
    expect(harness.token).toBeUndefined();
    expect(harness.dispose).toHaveBeenCalledOnce();
    expect(harness.clear).toHaveBeenCalledOnce();
  });
  it.each(["owner", "uuid"])(
    "never displays or writes a private read with mismatched %s binding",
    async part => {
      const value = fixture();
      if (part === "owner") value.ownerId = 2;
      else value.ledgerId = "22222222-2222-4222-8222-222222222222";
      harness.read.mockResolvedValue({ value, sha: "a".repeat(40) });
      mount();
      await screen.findByRole("alert");
      expect(screen.queryByRole("table")).toBeNull();
      expect(screen.queryByText("Synthetic camera")).toBeNull();
      expect(harness.write).not.toHaveBeenCalled();
    }
  );
  it("rechecks the fingerprint on explicit re-read and removes the previously verified version on mismatch", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByText("Synthetic camera");
    harness.read.mockResolvedValue({
      value: { ...fixture(), ownerId: 2 },
      sha: "c".repeat(40),
    });
    await user.click(screen.getByRole("button", { name: "重新讀取遠端帳本" }));
    await screen.findByRole("alert");
    expect(harness.read).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("table")).toBeNull();
    expect(harness.write).not.toHaveBeenCalled();
  });
  it("ignores a late digest after logout instead of restoring private data", async () => {
    let release!: (value: ArrayBuffer) => void;
    const pending = new Promise<ArrayBuffer>(resolve => {
      release = resolve;
    });
    const digest = vi.fn(() => pending);
    vi.stubGlobal("crypto", { subtle: { digest } });
    mount();
    await waitFor(() => expect(digest).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "登出並清除資料" }));
    release(Uint8Array.from(Buffer.from(harness.bindingHash, "hex")).buffer);
    await waitFor(() =>
      expect(screen.queryByText(/正在驗證私密儲存庫/)).toBeNull()
    );
    expect(screen.queryByRole("table")).toBeNull();
    expect(harness.write).not.toHaveBeenCalled();
  });
  it("locks mutations before digest and never sends a delayed save after logout", async () => {
    mount();
    await screen.findByText("Synthetic camera");
    fireEvent.click(screen.getByRole("button", { name: "回收桶（1）" }));
    let release!: (value: ArrayBuffer) => void;
    const pending = new Promise<ArrayBuffer>(resolve => {
      release = resolve;
    });
    const digest = vi.fn(() => pending);
    vi.stubGlobal("crypto", { subtle: { digest } });
    const restore = screen.getByRole("button", { name: "還原" });
    fireEvent.click(restore);
    fireEvent.click(restore);
    expect(digest).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "登出並清除資料" }));
    release(Uint8Array.from(Buffer.from(harness.bindingHash, "hex")).buffer);
    await waitFor(() => expect(screen.queryByRole("table")).toBeNull());
    expect(harness.write).not.toHaveBeenCalled();
  });
});
