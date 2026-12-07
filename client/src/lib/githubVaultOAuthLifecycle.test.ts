import { createHash, webcrypto } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("private authorization navigation lifecycle", () => {
  it("keeps the one-time verifier across the intentional GitHub redirect, then removes all authorization on pagehide/back", async () => {
    vi.resetModules();
    const events = new Map<string, (event: { persisted?: boolean }) => void>();
    const storage = new Map<string, string>();
    const sessionStorage = {
      setItem: (key: string, value: string) => storage.set(key, value),
      getItem: (key: string) => storage.get(key) ?? null,
      removeItem: (key: string) => storage.delete(key),
    };
    const location = {
      origin: "https://dicky818.github.io",
      pathname: "/valuable-items-ledger/private/",
      search: "",
      hash: "",
      assign: vi.fn(),
    };
    vi.stubGlobal("window", {
      location,
      sessionStorage,
      addEventListener: (
        name: string,
        listener: (event: { persisted?: boolean }) => void
      ) => events.set(name, listener),
      history: {
        replaceState: () => {
          location.search = "";
          location.hash = "";
        },
      },
    });
    vi.stubGlobal("sessionStorage", sessionStorage);
    vi.stubGlobal("crypto", webcrypto);
    vi.stubEnv("VITE_LEDGER_GH_CLIENT_ID", "Iv1.public-client");
    vi.stubEnv("VITE_LEDGER_GH_BROKER_ORIGIN", "https://broker.example.com");
    vi.stubEnv(
      "VITE_LEDGER_GH_BINDING_HASH",
      createHash("sha256")
        .update(
          "ledger-binding-v1:11111111-1111-4111-8111-111111111111:1",
          "utf8"
        )
        .digest("hex")
    );
    const token = `ghu_${"a".repeat(36)}`;
    // Exercise the actual broker handler using wholly synthetic upstream data.
    const { createWorker } = await import(
      "../../../auth/github-login/worker.mjs"
    );
    const upstream = vi.fn(async (url: string, init: RequestInit) => {
      let body: unknown;
      if (url === "https://github.com/login/oauth/access_token") {
        const payload = new URLSearchParams(init.body as string);
        expect(payload.get("client_id")).toBe("Iv1.public-client");
        expect(payload.get("redirect_uri")).toBe(
          "https://dicky818.github.io/valuable-items-ledger/auth/"
        );
        expect(payload.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43}$/);
        body = {
          access_token: token,
          token_type: "bearer",
          expires_in: 28800,
          scope: "",
        };
      } else if (url === "https://api.github.com/user") {
        body = { id: 285134635, type: "User" };
      } else if (url === "https://api.github.com/repositories/1487713996") {
        body = {
          id: 1487713996,
          owner: { id: 285134635, login: "Dicky818", type: "User" },
          private: true,
          has_pages: false,
        };
      } else
        throw new Error(
          "Unexpected upstream: no ledger or external endpoint is allowed"
        );
      return new Response(JSON.stringify(body), {
        headers: { "Content-Type": "application/json" },
      });
    });
    const worker = createWorker(upstream);
    const brokerFetch = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe("https://broker.example.com/exchange");
      expect(Object.keys(JSON.parse(init.body as string)).sort()).toEqual([
        "code",
        "code_verifier",
      ]);
      const headers = new Headers(init.headers);
      // The browser supplies Origin on this cross-origin CORS request.
      headers.set("Origin", location.origin);
      return worker.fetch(new Request(url, { ...init, headers }), {
        GITHUB_CLIENT_ID: "Iv1.public-client",
        GITHUB_CLIENT_SECRET: "synthetic-secret-for-test",
      });
    });
    vi.stubGlobal("fetch", brokerFetch);
    const oauth = await import("./githubVaultOAuth");
    await oauth.startGithubVaultLogin();
    const saved = JSON.parse(storage.get(oauth.GITHUB_VAULT_PKCE_KEY)!);
    events.get("pagehide")!({ persisted: false });
    expect(storage.has(oauth.GITHUB_VAULT_PKCE_KEY)).toBe(true);
    expect(oauth.getGithubVaultAccessToken()).toBeUndefined();
    location.pathname = "/valuable-items-ledger/auth/";
    location.search = `?code=temporary-code&state=${saved.state}`;
    await oauth.completeGithubVaultLogin();
    expect(storage.size).toBe(0);
    expect(oauth.getGithubVaultAccessToken()).toBe(token);
    expect(brokerFetch).toHaveBeenCalledOnce();
    expect(upstream).toHaveBeenCalledTimes(3);
    const clear = vi.fn();
    const unsubscribe = oauth.onGithubVaultSessionCleared(clear);
    events.get("pagehide")!({ persisted: true });
    expect(oauth.getGithubVaultAccessToken()).toBeUndefined();
    expect(storage.size).toBe(0);
    expect(clear).toHaveBeenCalledOnce();
    events.get("pageshow")!({ persisted: true });
    expect(clear).toHaveBeenCalledTimes(2);
    expect(oauth.getGithubVaultAccessToken()).toBeUndefined();
    unsubscribe();
    oauth.clearGithubVaultSession();
  });
});
