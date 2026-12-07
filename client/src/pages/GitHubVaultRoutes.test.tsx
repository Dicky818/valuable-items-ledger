// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "@/App";
vi.mock("@/lib/runtimeMode", () => ({
  isPagesPreview: true,
  pagesRouterBase: "/valuable-items-ledger",
}));
vi.mock("@/lib/trpc", () => ({
  trpc: new Proxy(
    {},
    {
      get: () => {
        throw new Error("Public/private Pages must not access backend hooks");
      },
    }
  ),
}));
vi.mock("@/lib/ledgerClient", () => ({ trpcClient: {} }));
vi.mock("@/lib/offlineLedger", () => ({
  offlineStoreFor: () => {
    throw new Error("Pages must not load owner storage");
  },
}));
const request = vi.fn(() => {
  throw new Error("Unconfigured Pages must not send requests");
});
beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("fetch", request);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    })),
  });
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
describe("Pages opt-in private route boundaries", () => {
  it.each([
    "/valuable-items-ledger/private",
    "/valuable-items-ledger/private/",
  ])(
    "renders explicit not-connected state directly at %s, not an empty ledger",
    async path => {
      window.history.replaceState(null, "", path);
      render(<App />);
      await screen.findByRole("heading", { name: "尚未連接私密帳本" });
      expect(screen.queryByRole("table")).toBeNull();
      expect(request).not.toHaveBeenCalled();
    }
  );
  it("links the unchanged guest preview to opt-in private entry without starting login", async () => {
    window.history.replaceState(null, "", "/valuable-items-ledger/");
    render(<App />);
    const entry = await screen.findByRole(
      "link",
      { name: "開啟私密 GitHub 帳本" },
      { timeout: 5000 }
    );
    expect(entry.getAttribute("href")).toBe("/valuable-items-ledger/private/");
    expect(request).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
    await userEvent.click(entry);
    await screen.findByRole("heading", { name: "尚未連接私密帳本" });
    expect(window.location.pathname).toBe("/valuable-items-ledger/private/");
    expect(request).not.toHaveBeenCalled();
  });
  it("renders real callback route and strips unsolicited callback parameters without a token exchange", async () => {
    window.history.replaceState(
      null,
      "",
      "/valuable-items-ledger/auth/?code=synthetic&state=wrong#access_token=not-used"
    );
    render(<App />);
    await screen.findByRole("heading", { name: "授權未完成，尚未連接" });
    expect(window.location.search).toBe("");
    expect(window.location.hash).toBe("");
    expect(request).not.toHaveBeenCalled();
    expect(screen.queryByRole("table")).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });
});
