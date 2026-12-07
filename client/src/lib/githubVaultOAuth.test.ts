import { createHash, webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  captureGithubVaultCallback,
  clearGithubVaultSession,
  completeGithubVaultLogin,
  getGithubVaultAccessToken,
  githubVaultConfig,
  GITHUB_PAGES_ORIGIN,
  GITHUB_VAULT_CALLBACK,
  GITHUB_VAULT_PKCE_KEY,
  GITHUB_VAULT_PKCE_TTL,
  GITHUB_VAULT_PRIVATE_PATH,
  onGithubVaultSessionCleared,
  startGithubVaultLogin,
} from "./githubVaultOAuth";

const values = new Map<string, string>();
const assign = vi.fn();
const request = vi.fn();
const location = {
  origin: GITHUB_PAGES_ORIGIN,
  pathname: GITHUB_VAULT_PRIVATE_PATH,
  search: "",
  hash: "",
  assign,
};
const storage = {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => {
    values.set(key, value);
  },
  removeItem: (key: string) => {
    values.delete(key);
  },
};
const replaceState = vi.fn((_state: unknown, _unused: string, path: string) => {
  location.pathname = path;
  location.search = "";
  location.hash = "";
});
const token = `ghu_${"a".repeat(36)}`;
const bindingHash = createHash("sha256")
  .update("ledger-binding-v1:11111111-1111-4111-8111-111111111111:1", "utf8")
  .digest("hex");
function brokerResponse(
  body: unknown = {
    access_token: token,
    token_type: "bearer",
    expires_in: 28800,
  },
  headers = { "Content-Type": "application/json", "Cache-Control": "no-store" }
) {
  return new Response(JSON.stringify(body), { headers });
}
async function pendingCallback() {
  await startGithubVaultLogin();
  const pending = JSON.parse(values.get(GITHUB_VAULT_PKCE_KEY)!);
  location.pathname = "/valuable-items-ledger/auth/";
  location.search = `?code=temporary-code&state=${pending.state}`;
  return pending;
}

beforeEach(() => {
  vi.stubGlobal("window", {
    location,
    history: { replaceState },
    sessionStorage: storage,
  });
  vi.stubGlobal("sessionStorage", storage);
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("fetch", request);
  vi.stubEnv("VITE_LEDGER_GH_CLIENT_ID", "Iv1.public-client");
  vi.stubEnv("VITE_LEDGER_GH_BROKER_ORIGIN", "https://broker.example.com");
  vi.stubEnv("VITE_LEDGER_GH_BINDING_HASH", bindingHash);
  location.origin = GITHUB_PAGES_ORIGIN;
  location.pathname = GITHUB_VAULT_PRIVATE_PATH;
  location.search = "";
  location.hash = "";
  request.mockReset();
  assign.mockReset();
  replaceState.mockClear();
  clearGithubVaultSession();
  values.clear();
});
afterEach(() => {
  clearGithubVaultSession();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("GitHub App private entry PKCE", () => {
  it("creates 256-bit state/verifier, S256 challenge and exact callback, without token scopes", async () => {
    await startGithubVaultLogin();
    const saved = JSON.parse(values.get(GITHUB_VAULT_PKCE_KEY)!);
    expect(saved.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(saved.state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const url = new URL(assign.mock.calls[0][0]);
    expect(url.origin).toBe("https://github.com");
    expect(url.pathname).toBe("/login/oauth/authorize");
    expect(url.searchParams.get("redirect_uri")).toBe(GITHUB_VAULT_CALLBACK);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    const digest = await webcrypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(saved.verifier)
    );
    expect(url.searchParams.get("code_challenge")).toBe(
      Buffer.from(digest).toString("base64url")
    );
    expect(url.searchParams.has("scope")).toBe(false);
    expect(request).not.toHaveBeenCalled();
    expect(values.size).toBe(1);
  });
  it.each([
    "http://broker.example.com",
    "https://broker.example.com/",
    "https://broker.example.com/path",
    "https://user@broker.example.com",
    "https://broker.example.com?next=evil",
    "https://localhost",
    "https://127.0.0.1",
    "https://broker.example.com:8443",
  ])("rejects non-exact/untrusted broker origin %s", async origin => {
    vi.stubEnv("VITE_LEDGER_GH_BROKER_ORIGIN", origin);
    expect(githubVaultConfig()).toBeUndefined();
    await expect(startGithubVaultLogin()).rejects.toThrow();
    expect(assign).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });
  it.each(["https://evil.example", "http://dicky818.github.io"])(
    "never initiates login on %s",
    async origin => {
      location.origin = origin;
      await expect(startGithubVaultLogin()).rejects.toThrow();
      expect(values.size).toBe(0);
      expect(assign).not.toHaveBeenCalled();
    }
  );
  it("exposes only a fingerprint, never the ledger UUID or original app owner ID", () => {
    expect(githubVaultConfig()).toEqual({
      clientId: "Iv1.public-client",
      brokerOrigin: "https://broker.example.com",
      bindingHash,
    });
  });
  it.each(["", "a".repeat(63), "a".repeat(65), "A".repeat(64), "g".repeat(64)])(
    "fails closed without a canonical independently imported fingerprint %s",
    async hash => {
      vi.stubEnv("VITE_LEDGER_GH_BINDING_HASH", hash);
      // Legacy plaintext settings cannot enable the entry or substitute a hash.
      vi.stubEnv(
        "VITE_LEDGER_GH_LEDGER_ID",
        "11111111-1111-4111-8111-111111111111"
      );
      vi.stubEnv("VITE_LEDGER_GH_LEDGER_OWNER_ID", "1");
      expect(githubVaultConfig()).toBeUndefined();
      await expect(startGithubVaultLogin()).rejects.toThrow();
      expect(values.size).toBe(0);
    }
  );
  it("strips callback URL before exchange and keeps only the App user token in memory", async () => {
    const pending = await pendingCallback();
    request.mockResolvedValue(brokerResponse());
    captureGithubVaultCallback();
    expect(location.search).toBe("");
    expect(location.hash).toBe("");
    expect(replaceState).toHaveBeenCalledWith(
      null,
      "",
      "/valuable-items-ledger/auth/"
    );
    await completeGithubVaultLogin();
    expect(getGithubVaultAccessToken()).toBe(token);
    expect(values.size).toBe(0);
    const [url, options] = request.mock.calls[0];
    expect(url).toBe("https://broker.example.com/exchange");
    expect(options).toMatchObject({
      method: "POST",
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
    });
    expect(JSON.parse(options.body)).toEqual({
      code: "temporary-code",
      code_verifier: pending.verifier,
    });
    await expect(completeGithubVaultLogin()).rejects.toThrow();
    expect(request).toHaveBeenCalledOnce();
    const listener = vi.fn();
    const unsubscribe = onGithubVaultSessionCleared(listener);
    clearGithubVaultSession();
    unsubscribe();
    expect(listener).toHaveBeenCalledOnce();
    expect(getGithubVaultAccessToken()).toBeUndefined();
  });
  it.each([
    "state",
    "expired",
    "future",
    "duplicate-code",
    "error",
    "hash-token",
    "wrong-path",
    "wrong-origin",
    "broker-query",
  ])("consumes and rejects %s callback without a request", async reason => {
    const pending = await pendingCallback();
    if (reason === "state")
      location.search = "?code=temporary-code&state=wrong";
    if (reason === "expired" || reason === "future") {
      pending.createdAt =
        Date.now() + (reason === "future" ? 10000 : -GITHUB_VAULT_PKCE_TTL);
      values.set(GITHUB_VAULT_PKCE_KEY, JSON.stringify(pending));
    }
    if (reason === "duplicate-code") location.search += "&code=second-code";
    if (reason === "error") location.search += "&error=access_denied";
    if (reason === "hash-token") location.hash = "#access_token=never-use";
    if (reason === "wrong-path") location.pathname = "/other/auth/";
    if (reason === "wrong-origin") location.origin = "https://evil.example";
    if (reason === "broker-query")
      location.search += "&broker=https://evil.example";
    await expect(completeGithubVaultLogin()).rejects.toThrow();
    expect(values.size).toBe(0);
    expect(request).not.toHaveBeenCalled();
    expect(location.search).toBe("");
    expect(location.hash).toBe("");
    expect(getGithubVaultAccessToken()).toBeUndefined();
  });
  it.each(["ghp_", "github_pat_", "ghs_", "gho_"])(
    "rejects %s credentials as a GitHub App user login",
    async prefix => {
      await pendingCallback();
      request.mockResolvedValue(
        brokerResponse({
          access_token: `${prefix}${"a".repeat(36)}`,
          token_type: "bearer",
        })
      );
      await expect(completeGithubVaultLogin()).rejects.toThrow();
      expect(getGithubVaultAccessToken()).toBeUndefined();
      expect(values.size).toBe(0);
    }
  );
  it("requires a no-store JSON broker response and does not expose its contents", async () => {
    await pendingCallback();
    request.mockResolvedValue(
      brokerResponse(undefined, {
        "Content-Type": "application/json",
        "Cache-Control": "public",
      })
    );
    await expect(completeGithubVaultLogin()).rejects.toThrow(
      "GitHub 授權未完成"
    );
    expect(getGithubVaultAccessToken()).toBeUndefined();
  });
  it("clears an expiring memory-only token without using refresh_token", async () => {
    await pendingCallback();
    request.mockResolvedValue(
      brokerResponse({
        access_token: token,
        token_type: "bearer",
        expires_in: 1,
        refresh_token: `ghr_${"b".repeat(36)}`,
      })
    );
    await completeGithubVaultLogin();
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 2000);
    expect(getGithubVaultAccessToken()).toBeUndefined();
    expect(values.size).toBe(0);
    expect(request).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });
});
