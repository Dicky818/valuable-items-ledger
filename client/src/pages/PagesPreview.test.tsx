// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "@/App";
import { useAuth } from "@/_core/hooks/useAuth";
import { startLogin } from "@/const";

vi.mock("@/lib/runtimeMode", () => ({
  isPagesPreview: true,
  pagesRouterBase: "/valuable-items-ledger",
}));
// Any backend hook access is a failure: Pages renders without a tRPC provider.
vi.mock("@/lib/trpc", () => ({
  trpc: new Proxy({}, { get: () => { throw new Error("Pages must not access tRPC"); } }),
}));
vi.mock("@/lib/ledgerClient", () => ({ trpcClient: {} }));
vi.mock("@/lib/offlineLedger", () => ({
  offlineStoreFor: () => { throw new Error("Pages must not load owner storage"); },
}));

const requests = vi.fn(() => { throw new Error("Pages must not send requests"); });
const serviceWorker = {
  register: vi.fn(),
  getRegistration: vi.fn(),
  getRegistrations: vi.fn(),
};

beforeEach(() => {
  // Existing Vitest config uses classic JSX; production Vite uses automatic JSX.
  vi.stubGlobal("React", React);
  vi.stubGlobal("fetch", requests);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })),
  });
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: serviceWorker });
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function expectPreview() {
  await screen.findByRole("heading", { name: "GitHub Pages 唯讀訪客預覽" });
  expect(screen.queryByRole("button", { name: "安全登入" })).toBeNull();
  expect(screen.queryByText("登出")).toBeNull();
  expect(localStorage.getItem("manus-runtime-user-info")).toBeNull();
  expect(requests).not.toHaveBeenCalled();
  expect(serviceWorker.getRegistration).not.toHaveBeenCalled();
  expect(serviceWorker.register).not.toHaveBeenCalled();
  expect(serviceWorker.getRegistrations).not.toHaveBeenCalled();
}

describe("backend-free Pages guest interface", () => {
  it.each([
    ["/valuable-items-ledger", "我的帳本"],
    ["/valuable-items-ledger/", "我的帳本"],
    ["/valuable-items-ledger/recycle", "回收桶"],
    ["/valuable-items-ledger/recycle/", "回收桶"],
  ])("renders the real shell at %s without backend or auth", async (path, heading) => {
    window.history.replaceState(null, "", path);
    render(<App />);
    await expectPreview();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(heading);
    expect(screen.getByRole("link", { name: heading }).getAttribute("aria-current")).toBe("page");
    if (heading === "我的帳本") {
      expect((screen.getByRole("button", { name: "新增物品" }) as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByRole("heading", { name: "分類資產分布" })).toBeTruthy();
      expect(screen.getByRole("heading", { name: "保固提醒" })).toBeTruthy();
      expect(screen.queryByText("正在整理您的匯率與合併估值…")).toBeNull();
    } else {
      expect(screen.getByText(/回收桶僅供介面預覽，無法刪除或還原物品/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "還原" })).toBeNull();
    }
  });

  it("uses basename-aware links and retains navigation and theme controls", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/valuable-items-ledger/");
    render(<App />);
    await expectPreview();
    expect(screen.getByRole("link", { name: "回收桶" }).getAttribute("href")).toBe("/valuable-items-ledger/recycle");
    expect(screen.getByRole("link", { name: "我的帳本" }).getAttribute("href")).toBe("/valuable-items-ledger/");
    await user.click(screen.getByRole("button", { name: "切換深色模式" }));
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    await user.click(screen.getByRole("link", { name: "回收桶" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("回收桶"));
    expect(window.location.pathname).toBe("/valuable-items-ledger/recycle");
    await user.click(screen.getByRole("link", { name: "我的帳本" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("我的帳本"));
    await user.keyboard("n");
    expect(screen.queryByRole("dialog")).toBeNull();
    await expectPreview();
  });

  it("never starts auth or writes OAuth state even if an entry point is invoked", async () => {
    let auth: ReturnType<typeof useAuth> | undefined;
    function Probe() {
      auth = useAuth({ redirectOnUnauthenticated: true });
      return <span>{auth.isAuthenticated ? "authenticated" : "guest"}</span>;
    }
    window.history.replaceState(null, "", "/valuable-items-ledger/");
    const initialCookie = document.cookie;
    render(<Probe />);
    expect(screen.getByText("guest")).toBeTruthy();
    await auth?.refresh();
    await auth?.logout();
    startLogin();
    expect(document.cookie).toBe(initialCookie);
    expect(window.location.pathname).toBe("/valuable-items-ledger/");
    expect(requests).not.toHaveBeenCalled();
  });

  it("the Pages entry point neither registers nor cleans up service workers", async () => {
    window.history.replaceState(null, "", "/valuable-items-ledger/");
    const container = document.createElement("div");
    container.id = "root";
    document.body.appendChild(container);
    const unmount = vi.fn();
    const renderApp = vi.fn();
    vi.doMock("react-dom/client", () => ({
      createRoot: () => ({ render: renderApp, unmount }),
    }));
    try {
      await act(async () => { await import("@/main"); });
      window.dispatchEvent(new Event("load"));
      expect(renderApp).toHaveBeenCalledOnce();
      expect(serviceWorker.register).not.toHaveBeenCalled();
      expect(serviceWorker.getRegistration).not.toHaveBeenCalled();
      expect(serviceWorker.getRegistrations).not.toHaveBeenCalled();
      expect(requests).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock("react-dom/client");
      container.remove();
    }
  });
});
