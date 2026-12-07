import { POLICY } from "./policy.mjs";

export const PENDING_KEY = "valuable-items-ledger.github-login.pending.v1";
const PENDING_MS = 10 * 60 * 1000;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const STATE = /^[A-Za-z0-9_-]{43}$/;
const TOKEN = /^ghu_[A-Za-z0-9]{16,255}$/;

function base64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function equalState(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let different = 0;
  for (let i = 0; i < a.length; i++) different |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return different === 0;
}

/** Configure only the public App client ID and independently hosted Worker origin.
 * No token/secret is persisted. Keep one instance alive on the callback SPA route.
 * Dependencies are injectable for offline Node tests; no ledger API is implemented.
 */
export function createGitHubLogin({ clientId, workerOrigin }, {
  browser = globalThis.window,
  cryptoImpl = globalThis.crypto,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  setTimer = globalThis.setTimeout,
  clearTimer = globalThis.clearTimeout,
} = {}) {
  if (typeof clientId !== "string" || !/^[A-Za-z0-9._-]{1,200}$/.test(clientId)) {
    throw new Error("invalid_public_client_id");
  }
  let worker;
  try { worker = new URL(workerOrigin); } catch { throw new Error("invalid_worker_origin"); }
  if (worker.protocol !== "https:" || worker.username || worker.password ||
      worker.pathname !== "/" || worker.search || worker.hash) {
    throw new Error("invalid_worker_origin");
  }
  const exchangeUrl = `${worker.origin}/exchange`;
  let session = null;
  let expiryTimer = null;
  let inFlight = null;
  let generation = 0;

  function checkOrigin() {
    if (!browser || browser.location.origin !== POLICY.origin) {
      throw new Error("pages_origin_required");
    }
  }

  function clearSession() {
    session = null;
    if (expiryTimer !== null) clearTimer(expiryTimer);
    expiryTimer = null;
  }

  function logout() {
    generation += 1;
    inFlight?.abort();
    inFlight = null;
    clearSession();
    browser?.sessionStorage.removeItem(PENDING_KEY);
    // Local logout only. No refresh or upstream revocation service call.
  }

  async function beginLogin() {
    checkOrigin();
    logout();
    const thisGeneration = generation;
    const state = base64url(cryptoImpl.getRandomValues(new Uint8Array(32)));
    const verifier = base64url(cryptoImpl.getRandomValues(new Uint8Array(32)));
    const digest = await cryptoImpl.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    if (thisGeneration !== generation) throw new Error("login_cancelled");
    const authorize = new URL(POLICY.authorizeEndpoint);
    authorize.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: POLICY.redirectUri,
      state,
      code_challenge: base64url(new Uint8Array(digest)),
      code_challenge_method: "S256",
    }).toString();
    // This is the only write to browser storage; no token is ever written.
    browser.sessionStorage.setItem(PENDING_KEY, JSON.stringify({
      state, code_verifier: verifier, created_at: now(),
    }));
    try { browser.location.assign(authorize.href); }
    catch {
      browser.sessionStorage.removeItem(PENDING_KEY);
      throw new Error("navigation_failed");
    }
  }

  async function finishLogin() {
    checkOrigin();
    const callback = new URL(browser.location.href);
    if (`${callback.origin}${callback.pathname}` !== POLICY.redirectUri) {
      throw new Error("fixed_callback_required");
    }
    generation += 1;
    const thisGeneration = generation;
    inFlight?.abort();
    inFlight = null;
    clearSession();
    const pendingText = browser.sessionStorage.getItem(PENDING_KEY);
    browser.sessionStorage.removeItem(PENDING_KEY); // Consume BEFORE any asynchronous work.
    browser.history.replaceState(null, "", POLICY.redirectUri); // Remove code/state/error/fragment.
    let pending;
    try { pending = JSON.parse(pendingText); } catch { throw new Error("invalid_login_state"); }
    const query = callback.searchParams;
    const state = query.get("state");
    if (!pending || !STATE.test(pending.state) || !VERIFIER.test(pending.code_verifier) ||
        !Number.isSafeInteger(pending.created_at) || pending.created_at > now() ||
        now() - pending.created_at > PENDING_MS || query.getAll("state").length !== 1 ||
        !equalState(pending.state, state)) {
      throw new Error("invalid_login_state");
    }
    if (query.has("error")) throw new Error("github_authorization_denied");
    const code = query.get("code");
    if (query.getAll("code").length !== 1 || !/^[A-Za-z0-9_-]{1,256}$/.test(code || "")) {
      throw new Error("invalid_authorization_code");
    }
    const controller = new AbortController();
    inFlight = controller;
    const timeout = setTimer(() => controller.abort(), 35_000);
    const started = now();
    try {
      const response = await fetchImpl(exchangeUrl, {
        method: "POST",
        mode: "cors",
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, code_verifier: pending.code_verifier }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("exchange_rejected");
      const result = await response.json();
      if (!result || !TOKEN.test(result.access_token || "") || result.token_type !== "bearer" ||
          !Number.isSafeInteger(result.expires_in) || result.expires_in <= 0 ||
          result.expires_in > POLICY.maxTokenSeconds || Object.keys(result).length !== 3) {
        throw new Error("invalid_exchange_response");
      }
      const expiresAt = started + result.expires_in * 1000;
      if (thisGeneration !== generation || expiresAt <= now()) throw new Error("login_cancelled");
      session = { accessToken: result.access_token, expiresAt };
      expiryTimer = setTimer(clearSession, expiresAt - now());
      return { expiresAt }; // Token stays in this closure; caller opts in using getAccessToken().
    } catch {
      if (thisGeneration === generation) clearSession();
      // No exception/upstream body may expose token, code, verifier, or secret.
      throw new Error("login_failed");
    } finally {
      clearTimer(timeout);
      if (inFlight === controller) inFlight = null;
    }
  }

  function getAccessToken() {
    if (!session || session.expiresAt <= now()) {
      clearSession();
      return null;
    }
    return session.accessToken;
  }

  return Object.freeze({ beginLogin, finishLogin, getAccessToken, logout });
}
