// This module is independent of Manus auth, owner storage, and query caches.
export const GITHUB_PAGES_ORIGIN = "https://dicky818.github.io";
export const GITHUB_PAGES_BASE = "/valuable-items-ledger/";
export const GITHUB_VAULT_CALLBACK = `${GITHUB_PAGES_ORIGIN}${GITHUB_PAGES_BASE}auth/`;
export const GITHUB_VAULT_PRIVATE_PATH = `${GITHUB_PAGES_BASE}private/`;
export const GITHUB_VAULT_REPOSITORY_URL =
  "https://github.com/Dicky818/valuable-items-ledger-data";
export const GITHUB_VAULT_PKCE_KEY = "ledger.github-app.pkce.v1";
export const GITHUB_VAULT_PKCE_TTL = 10 * 60 * 1000;

export interface GithubVaultConfig {
  clientId: string;
  brokerOrigin: string;
  bindingHash: string;
}

export function githubVaultConfig(): GithubVaultConfig | undefined {
  const clientId: unknown = import.meta.env.VITE_LEDGER_GH_CLIENT_ID;
  const brokerOrigin: unknown = import.meta.env.VITE_LEDGER_GH_BROKER_ORIGIN;
  const bindingHash: unknown = import.meta.env.VITE_LEDGER_GH_BINDING_HASH;
  if (
    typeof clientId !== "string" ||
    !/^Iv[A-Za-z0-9_.-]{5,96}$/.test(clientId) ||
    typeof brokerOrigin !== "string" ||
    typeof bindingHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(bindingHash)
  )
    return;
  try {
    const url = new URL(brokerOrigin);
    // A single exact origin only: no query override, path, userinfo or local broker.
    if (
      url.protocol !== "https:" ||
      url.origin !== brokerOrigin ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash ||
      url.port ||
      !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(
        url.hostname
      ) ||
      url.hostname.endsWith(".localhost") ||
      url.hostname.endsWith(".local")
    )
      return;
    return { clientId, brokerOrigin, bindingHash };
  } catch {
    return;
  }
}

export function isTrustedGithubPagesLocation(
  location: Pick<Location, "origin" | "pathname"> = window.location
) {
  return (
    location.origin === GITHUB_PAGES_ORIGIN &&
    (location.pathname === GITHUB_VAULT_PRIVATE_PATH ||
      location.pathname === `${GITHUB_PAGES_BASE}auth/`)
  );
}

export class GithubVaultOAuthError extends Error {
  constructor(message = "GitHub 授權未完成；請重新登入。") {
    super(message);
    this.name = "GithubVaultOAuthError";
  }
}

let accessToken: string | undefined;
let tokenExpiry = 0;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
let capturedCallback:
  | { search: string; hash: string; trusted: boolean }
  | undefined;
let exchangeController: AbortController | undefined;
let generation = 0;
let leavingForGithub = false;
const clearListeners = new Set<() => void>();

export function getGithubVaultAccessToken() {
  if (accessToken && Date.now() >= tokenExpiry) clearGithubVaultSession();
  return accessToken;
}
export function onGithubVaultSessionCleared(listener: () => void) {
  clearListeners.add(listener);
  return () => {
    clearListeners.delete(listener);
  };
}
function resetGithubVaultSession(removePending: boolean) {
  generation++;
  leavingForGithub = false;
  accessToken = undefined;
  tokenExpiry = 0;
  clearTimeout(expiryTimer);
  expiryTimer = undefined;
  exchangeController?.abort();
  exchangeController = undefined;
  capturedCallback = undefined;
  if (removePending) {
    try {
      window.sessionStorage.removeItem(GITHUB_VAULT_PKCE_KEY);
    } catch {
      /* Fail closed. */
    }
  }
  clearListeners.forEach(listener => listener());
}
export function clearGithubVaultSession() {
  resetGithubVaultSession(true);
}

// Invoked at App module initialization, before any callback component is rendered.
// The emitted callback HTML also sets no-referrer for the initial module requests.
export function captureGithubVaultCallback() {
  if (
    typeof window === "undefined" ||
    !/\/auth\/?$/.test(window.location.pathname)
  )
    return;
  const { search, hash } = window.location;
  const trusted =
    window.location.origin === GITHUB_PAGES_ORIGIN &&
    window.location.pathname === `${GITHUB_PAGES_BASE}auth/`;
  window.history.replaceState(null, "", window.location.pathname);
  if (capturedCallback === undefined)
    capturedCallback = { search, hash, trusted };
}

function randomUrlSafe() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...Array.from(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export async function startGithubVaultLogin() {
  const config = githubVaultConfig();
  clearGithubVaultSession();
  if (
    !config ||
    !isTrustedGithubPagesLocation() ||
    window.location.pathname !== GITHUB_VAULT_PRIVATE_PATH ||
    !crypto.subtle
  )
    throw new GithubVaultOAuthError(
      "尚未連接，或目前網址不是已核准的 GitHub Pages 私密入口。"
    );
  const epoch = generation;
  const verifier = randomUrlSafe();
  const state = randomUrlSafe();
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier)
  );
  if (generation !== epoch) throw new GithubVaultOAuthError();
  const challenge = btoa(
    String.fromCharCode(...Array.from(new Uint8Array(digest)))
  )
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const pending = {
    verifier,
    state,
    createdAt: Date.now(),
    clientId: config.clientId,
    brokerOrigin: config.brokerOrigin,
    redirectUri: GITHUB_VAULT_CALLBACK,
  };
  try {
    window.sessionStorage.setItem(
      GITHUB_VAULT_PKCE_KEY,
      JSON.stringify(pending)
    );
  } catch {
    throw new GithubVaultOAuthError(
      "此瀏覽器無法儲存一次性登入驗證；登入未啟動。"
    );
  }
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", GITHUB_VAULT_CALLBACK);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("allow_signup", "false");
  // GitHub App permissions, not broad OAuth/PAT scopes; no offline_access request.
  // A full GitHub navigation must retain the one-time verifier, not a token.
  leavingForGithub = true;
  try {
    window.location.assign(url.href);
  } catch {
    clearGithubVaultSession();
    throw new GithubVaultOAuthError();
  }
}

async function readBrokerResponse(response: Response): Promise<unknown> {
  if (!response.body) throw new GithubVaultOAuthError();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > 16384) throw new GithubVaultOAuthError();
      chunks.push(chunk.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* No response details exposed. */
    }
    reader.releaseLock();
  }
}

export async function completeGithubVaultLogin() {
  captureGithubVaultCallback();
  const callback = capturedCallback;
  capturedCallback = undefined;
  // Consume verifier/state before any validation or exchange: every attempt is one-time.
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(GITHUB_VAULT_PKCE_KEY);
    sessionStorage.removeItem(GITHUB_VAULT_PKCE_KEY);
  } catch {
    throw new GithubVaultOAuthError();
  }
  const config = githubVaultConfig();
  if (
    !callback?.trusted ||
    !config ||
    callback.hash ||
    !raw ||
    callback.search.length > 2048
  )
    throw new GithubVaultOAuthError();
  const params = new URLSearchParams(callback.search);
  if (
    params.has("error") ||
    Array.from(params.keys()).some(key => !["code", "state"].includes(key)) ||
    params.getAll("code").length !== 1 ||
    params.getAll("state").length !== 1
  )
    throw new GithubVaultOAuthError();
  const code = params.get("code");
  const state = params.get("state");
  let pending: unknown;
  try {
    pending = JSON.parse(raw);
  } catch {
    throw new GithubVaultOAuthError();
  }
  if (!pending || typeof pending !== "object" || Array.isArray(pending))
    throw new GithubVaultOAuthError();
  const saved = pending as Record<string, unknown>;
  if (
    Object.keys(saved).sort().join(",") !==
      "brokerOrigin,clientId,createdAt,redirectUri,state,verifier" ||
    typeof saved.verifier !== "string" ||
    !/^[A-Za-z0-9_-]{43}$/.test(saved.verifier) ||
    typeof saved.state !== "string" ||
    !/^[A-Za-z0-9_-]{43}$/.test(saved.state) ||
    state !== saved.state ||
    typeof saved.createdAt !== "number" ||
    !Number.isSafeInteger(saved.createdAt) ||
    Date.now() < saved.createdAt ||
    Date.now() - saved.createdAt >= GITHUB_VAULT_PKCE_TTL ||
    saved.clientId !== config.clientId ||
    saved.brokerOrigin !== config.brokerOrigin ||
    saved.redirectUri !== GITHUB_VAULT_CALLBACK ||
    typeof code !== "string" ||
    !/^[A-Za-z0-9_-]{1,256}$/.test(code)
  )
    throw new GithubVaultOAuthError();
  const epoch = generation;
  const controller = new AbortController();
  exchangeController?.abort();
  exchangeController = controller;
  const timeout = setTimeout(() => controller.abort(), 30000);
  const endpoint = `${config.brokerOrigin}/exchange`;
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        code,
        code_verifier: saved.verifier,
      }),
      mode: "cors",
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
    });
    if (
      !response.ok ||
      response.redirected ||
      (response.url && response.url !== endpoint) ||
      ["opaque", "opaqueredirect", "error"].includes(response.type) ||
      !/^application\/json(?:\s*;|$)/i.test(
        response.headers.get("Content-Type") ?? ""
      ) ||
      !/\bno-store\b/i.test(response.headers.get("Cache-Control") ?? "")
    )
      throw new GithubVaultOAuthError();
    const value = await readBrokerResponse(response);
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new GithubVaultOAuthError();
    const result = value as Record<string, unknown>;
    // Accept GitHub App user tokens only. PAT/installation/OAuth tokens are not login.
    if (
      typeof result.access_token !== "string" ||
      !/^ghu_[A-Za-z0-9]{16,255}$/.test(result.access_token) ||
      result.token_type !== "bearer" ||
      !Number.isSafeInteger(result.expires_in) ||
      (result.expires_in as number) <= 0 ||
      (result.expires_in as number) > 28800 ||
      controller.signal.aborted ||
      epoch !== generation
    )
      throw new GithubVaultOAuthError();
    accessToken = result.access_token;
    // Never store refresh tokens or accept non-expiring authorization.
    const seconds = result.expires_in as number;
    tokenExpiry = Date.now() + seconds * 1000;
    expiryTimer = setTimeout(clearGithubVaultSession, seconds * 1000);
  } catch {
    throw new GithubVaultOAuthError();
  } finally {
    controller.abort();
    clearTimeout(timeout);
    if (exchangeController === controller) exchangeController = undefined;
  }
}

if (typeof window !== "undefined") {
  // BFCache/back/reload must not retain authorization. The private page subscribes
  // and removes its document/editor state synchronously when this fires.
  window.addEventListener("pagehide", () =>
    resetGithubVaultSession(!leavingForGithub)
  );
  window.addEventListener("pageshow", event => {
    if (event.persisted) clearGithubVaultSession();
  });
}
