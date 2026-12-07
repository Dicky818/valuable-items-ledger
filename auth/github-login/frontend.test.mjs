import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto, createHash } from "node:crypto";
import { createGitHubLogin, PENDING_KEY } from "./frontend.mjs";
import { POLICY } from "./policy.mjs";

const ACCESS = `ghu_${"B".repeat(36)}`;
function fixture({ result = { access_token: ACCESS, token_type: "bearer", expires_in: 100 }, status = 200 } = {}) {
  const values = new Map();
  const writes = [];
  const calls = [];
  const timers = new Map();
  let timerId = 0;
  let time = 1000;
  const browser = {
    location: { origin: POLICY.origin, href: `${POLICY.origin}/valuable-items-ledger/`, assign(url) { this.assigned = url; } },
    history: { replaceState(_state, _title, url) { browser.location.href = url; } },
    sessionStorage: {
      setItem(key, value) { writes.push({ key, value }); values.set(key, value); },
      getItem(key) { return values.get(key) ?? null; },
      removeItem(key) { values.delete(key); },
    },
  };
  const login = createGitHubLogin({ clientId: "synthetic-client", workerOrigin: "https://exchange.invalid" }, {
    browser, cryptoImpl: webcrypto, now: () => time,
    setTimer(callback, ms) { const id = ++timerId; timers.set(id, { callback, ms }); return id; },
    clearTimer(id) { timers.delete(id); },
    fetchImpl: async (url, init) => {
      assert.equal(url, "https://exchange.invalid/exchange");
      assert.equal(values.has(PENDING_KEY), false, "pending state consumed before fetch");
      assert.equal(browser.location.href, POLICY.redirectUri, "callback URL scrubbed before fetch");
      calls.push({ url, init });
      return new Response(JSON.stringify(result), { status, headers: { "Content-Type": "application/json" } });
    },
  });
  function pending() { return JSON.parse(values.get(PENDING_KEY)); }
  function callback(state = pending()?.state, suffix = "") {
    browser.location.href = `${POLICY.redirectUri}?code=synthetic-code&state=${state}${suffix}`;
  }
  return { login, browser, calls, writes, values, timers, pending, callback, setTime(value) { time = value; } };
}

test("authorize uses GitHub App, fixed callback and cryptographically generated S256, without scope", async () => {
  const f = fixture();
  await f.login.beginLogin();
  const authorize = new URL(f.browser.location.assigned);
  assert.equal(`${authorize.origin}${authorize.pathname}`, POLICY.authorizeEndpoint);
  assert.equal(authorize.searchParams.get("client_id"), "synthetic-client");
  assert.equal(authorize.searchParams.get("redirect_uri"), POLICY.redirectUri);
  assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
  assert.equal(authorize.searchParams.has("scope"), false);
  const pending = f.pending();
  assert.match(pending.state, /^[A-Za-z0-9_-]{43}$/);
  assert.match(pending.code_verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(pending.state, pending.code_verifier);
  assert.equal(authorize.searchParams.get("state"), pending.state);
  assert.equal(authorize.searchParams.get("code_challenge"),
    createHash("sha256").update(pending.code_verifier).digest("base64url"));
  assert.equal(f.calls.length, 0);
  assert.deepEqual(Object.keys(pending).sort(), ["code_verifier", "created_at", "state"]);
});
test("successful callback posts only code/verifier, token remains in memory and callback cannot replay", async () => {
  const f = fixture();
  await f.login.beginLogin();
  const pending = f.pending();
  f.callback();
  const result = await f.login.finishLogin();
  assert.deepEqual(result, { expiresAt: 101000 });
  assert.equal(f.login.getAccessToken(), ACCESS);
  const { init } = f.calls[0];
  assert.deepEqual(JSON.parse(init.body), { code: "synthetic-code", code_verifier: pending.code_verifier });
  assert.equal(init.method, "POST");
  assert.equal(init.mode, "cors");
  assert.equal(init.credentials, "omit");
  assert.equal(init.redirect, "error");
  assert.equal(init.cache, "no-store");
  assert.equal(init.referrerPolicy, "no-referrer");
  assert.deepEqual(init.headers, { "Content-Type": "application/json" });
  assert.equal(f.values.size, 0);
  assert.ok(f.writes.every(({ value }) => !value.includes(ACCESS)));
  assert.equal(f.writes.length, 1);
  assert.ok(!f.browser.location.href.includes("code="));
  await assert.rejects(f.login.finishLogin(), /invalid_login_state/);
  assert.equal(f.calls.length, 1);
  assert.equal(f.login.getAccessToken(), null);
});
test("new authorize replaces the old pending attempt", async () => {
  const f = fixture();
  await f.login.beginLogin();
  const old = f.pending();
  await f.login.beginLogin();
  assert.notEqual(f.pending().state, old.state);
  f.callback(old.state);
  await assert.rejects(f.login.finishLogin(), /invalid_login_state/);
  assert.equal(f.calls.length, 0);
  assert.equal(f.values.size, 0);
});
for (const variation of ["mismatch", "missing", "duplicate", "expired", "future", "invalid-json", "bad-verifier"]) {
  test(`state fails closed before exchange: ${variation}`, async () => {
    const f = fixture();
    await f.login.beginLogin();
    const pending = f.pending();
    f.callback();
    if (variation === "mismatch") f.callback("x".repeat(43));
    if (variation === "missing") f.values.clear();
    if (variation === "duplicate") f.callback(pending.state, `&state=${pending.state}`);
    if (variation === "expired") f.setTime(601001);
    if (variation === "future") f.setTime(999);
    if (variation === "invalid-json") f.values.set(PENDING_KEY, "{");
    if (variation === "bad-verifier") f.values.set(PENDING_KEY, JSON.stringify({ ...pending, code_verifier: "bad" }));
    await assert.rejects(f.login.finishLogin(), /invalid_login_state/);
    assert.equal(f.calls.length, 0);
    assert.equal(f.values.size, 0);
    assert.equal(f.browser.location.href, POLICY.redirectUri);
  });
}
test("GitHub denial discards pending attempt and scrubs provider error without a fetch", async () => {
  const f = fixture();
  await f.login.beginLogin();
  f.browser.location.href = `${POLICY.redirectUri}?state=${f.pending().state}&error=access_denied&error_description=private-data#secret`;
  await assert.rejects(f.login.finishLogin(), /github_authorization_denied/);
  assert.equal(f.calls.length, 0);
  assert.equal(f.values.size, 0);
  assert.equal(f.browser.location.href, POLICY.redirectUri);
});
test("duplicate authorization code is not exchanged", async () => {
  const f = fixture();
  await f.login.beginLogin();
  f.callback(f.pending().state, "&code=second");
  await assert.rejects(f.login.finishLogin(), /invalid_authorization_code/);
  assert.equal(f.calls.length, 0);
});
test("exact Pages origin and fixed callback path are required", async () => {
  const f = fixture();
  f.browser.location.origin = "https://evil.invalid";
  await assert.rejects(f.login.beginLogin(), /pages_origin_required/);
  assert.equal(f.writes.length, 0);
  f.browser.location.origin = POLICY.origin;
  await f.login.beginLogin();
  f.browser.location.href = `${POLICY.origin}/adjacent-repo/auth/?code=a&state=${f.pending().state}`;
  await assert.rejects(f.login.finishLogin(), /fixed_callback_required/);
  assert.equal(f.calls.length, 0);
});
for (const origin of ["http://exchange.invalid", "https://exchange.invalid/exchange", "https://user:pass@exchange.invalid",
  "https://exchange.invalid/?x=1", "https://exchange.invalid/#fragment"]) {
  test(`reject non-origin Worker configuration ${origin}`, () => {
    assert.throws(() => createGitHubLogin({ clientId: "synthetic-client", workerOrigin: origin }), /invalid_worker_origin/);
  });
}
for (const change of [{ expires_in: 28801 }, { expires_in: 0 }, { expires_in: "100" },
  { access_token: "ghp_not_a_short_lived_user_token" }, { token_type: "mac" },
  { refresh_token: "never-store-this" }]) {
  test(`bad exchange cannot establish a session ${JSON.stringify(change)}`, async () => {
    const f = fixture({ result: { access_token: ACCESS, token_type: "bearer", expires_in: 100, ...change } });
    await f.login.beginLogin();
    f.callback();
    await assert.rejects(f.login.finishLogin(), /login_failed/);
    assert.equal(f.login.getAccessToken(), null);
    assert.equal(f.values.size, 0);
    assert.equal(f.timers.size, 0);
  });
}
test("failed exchange is generic, one-use and never persisted", async () => {
  const f = fixture({ status: 403, result: { error: "private-upstream-secret" } });
  await f.login.beginLogin();
  f.callback();
  await assert.rejects(f.login.finishLogin(), { message: "login_failed" });
  assert.equal(f.login.getAccessToken(), null);
  assert.equal(f.values.size, 0);
});
test("expiry clears memory without a refresh call", async () => {
  const f = fixture();
  await f.login.beginLogin();
  f.callback();
  await f.login.finishLogin();
  assert.equal(f.timers.size, 1);
  f.setTime(101000);
  assert.equal(f.login.getAccessToken(), null);
  assert.equal(f.timers.size, 0);
  assert.equal(f.calls.length, 1);
});
test("logout clears token, pending state and timers, makes no upstream request", async () => {
  const f = fixture();
  await f.login.beginLogin();
  f.callback();
  await f.login.finishLogin();
  f.login.logout();
  assert.equal(f.login.getAccessToken(), null);
  assert.equal(f.values.size, 0);
  assert.equal(f.timers.size, 0);
  assert.equal(f.calls.length, 1);
});
