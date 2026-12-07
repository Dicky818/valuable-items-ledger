import test from "node:test";
import assert from "node:assert/strict";
import worker, { createWorker, POLICY } from "./worker.mjs";

const SECRET = "synthetic-secret-do-not-use";
const ACCESS = `ghu_${"A".repeat(36)}`;
const REFRESH = "synthetic-refresh-never-return";
const ENV = { GITHUB_CLIENT_ID: "synthetic-public-client", GITHUB_CLIENT_SECRET: SECRET };
const PAYLOAD = { code: "synthetic-code", code_verifier: "v".repeat(43) };
const TOKEN = { access_token: ACCESS, token_type: "bearer", expires_in: 28800,
  refresh_token: REFRESH, refresh_token_expires_in: 15811200, scope: "" };
const USER = { id: POLICY.userId, login: "dicky818", type: "User" };
const REPO = { id: POLICY.repoId, owner: { id: POLICY.userId, login: "dicky818", type: "User" },
  private: true, has_pages: false };
const json = (value, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { "Content-Type": "application/json" },
});
function request({ method = "POST", origin = POLICY.origin, path = "/exchange", body = JSON.stringify(PAYLOAD), headers = {} } = {}) {
  const all = new Headers({ "Content-Type": "application/json", ...headers });
  if (origin !== null) all.set("Origin", origin);
  return new Request(`https://exchange.invalid${path}`, {
    method, headers: all, ...(method !== "GET" && method !== "HEAD" ? { body } : {}),
  });
}
function fixture({ token = TOKEN, user = USER, repo = REPO, responses, now = () => 1000 } = {}) {
  const calls = [];
  const expected = [POLICY.tokenEndpoint, POLICY.userEndpoint, POLICY.repoEndpoint];
  const values = [token, user, repo];
  const handler = createWorker(async (url, init) => {
    const index = calls.length;
    assert.equal(url, expected[index], "only fixed GitHub endpoints are permitted");
    calls.push({ url, init });
    return responses?.[index] || json(values[index]);
  }, now);
  return { calls, handler, run: (req = request(), env = ENV) => handler.fetch(req, env) };
}
async function failure(f, req, status, code, expectedCalls = 0) {
  const response = await f.run(req);
  assert.equal(response.status, status);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), { error: code });
  assert.equal(f.calls.length, expectedCalls);
}

test("standard Worker default export", () => assert.equal(typeof worker.fetch, "function"));
test("successful gate returns only short-lived access token after all three fixed calls", async () => {
  const f = fixture();
  const response = await f.run();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), POLICY.origin);
  assert.equal(response.headers.get("Access-Control-Allow-Credentials"), null);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.match(response.headers.get("Vary"), /Origin/);
  assert.deepEqual(await response.json(), { access_token: ACCESS, token_type: "bearer", expires_in: 28795 });
  assert.equal(f.calls.length, 3);
  const body = new URLSearchParams(f.calls[0].init.body);
  assert.deepEqual(Object.fromEntries(body), { ...PAYLOAD, client_id: ENV.GITHUB_CLIENT_ID,
    client_secret: SECRET, redirect_uri: POLICY.redirectUri });
  for (const { init } of f.calls) {
    assert.equal(init.redirect, "manual");
    assert.equal(init.cache, "no-store");
    assert.ok(init.signal instanceof AbortSignal);
  }
  for (const { init } of f.calls.slice(1)) {
    assert.equal(init.headers.Authorization, `Bearer ${ACCESS}`);
    assert.equal(init.headers["X-GitHub-Api-Version"], "2022-11-28");
    assert.ok(!JSON.stringify(init).includes(SECRET));
    assert.equal(init.body, undefined);
  }
});

for (const origin of [null, "null", "http://dicky818.github.io", "https://dicky818.github.io/",
  "https://dicky818.github.io.evil.invalid", "https://evil.invalid", "https://dicky818.github.io:443"] ) {
  test(`reject exact-origin mismatch: ${origin}`, async () => {
    const f = fixture();
    const response = await f.run(request({ origin }));
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(f.calls.length, 0);
  });
}
test("CORS is origin-only: an allowed Origin has no path-isolation claim", async () => {
  const f = fixture();
  const response = await f.run(request({ headers: { Referer: `${POLICY.origin}/adjacent-repo/` } }));
  assert.equal(response.status, 200);
  assert.equal(f.calls.length, 3); // Actual identity/repo checks still gate release.
});
test("strict valid OPTIONS contains only POST and Content-Type, never credentials", async () => {
  const f = fixture();
  const response = await f.run(request({ method: "OPTIONS", body: undefined, headers: {
    "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "Content-Type",
  } }));
  assert.equal(response.status, 204);
  assert.equal(await response.text(), "");
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), POLICY.origin);
  assert.equal(response.headers.get("Access-Control-Allow-Methods"), "POST");
  assert.equal(response.headers.get("Access-Control-Allow-Headers"), "Content-Type");
  assert.equal(response.headers.get("Access-Control-Allow-Credentials"), null);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(f.calls.length, 0);
});
for (const headers of [ {}, { "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "Content-Type" },
  { "Access-Control-Request-Method": "POST" },
  { "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "Content-Type, Authorization" },
  { "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "Content-Type, Content-Type" }]) {
  test(`deny preflight ${JSON.stringify(headers)}`, async () => {
    await failure(fixture(), request({ method: "OPTIONS", body: undefined, headers }), 403, "preflight_not_allowed");
  });
}
for (const path of ["/", "/exchange/", "/exchange?redirect_uri=https://evil.invalid", "/refresh", "/authorize", "/repositories/1487713996"]) {
  test(`no other route: ${path}`, async () => failure(fixture(), request({ path }), 404, "not_found"));
}
for (const method of ["GET", "PUT", "DELETE", "HEAD"]) {
  test(`deny method ${method}`, async () => failure(fixture(), request({ method }), 405, "method_not_allowed"));
}
test("unsupported media type fails without exchange", async () => {
  await failure(fixture(), request({ headers: { "Content-Type": "text/plain" } }), 415, "json_required");
});
for (const value of [null, [], {}, { ...PAYLOAD, redirect_uri: "https://evil.invalid" },
  { ...PAYLOAD, repo_id: 1 }, { ...PAYLOAD, client_secret: "attacker" },
  { ...PAYLOAD, code: "" }, { ...PAYLOAD, code: "a".repeat(257) }, { ...PAYLOAD, code: "code&injection=1" },
  { ...PAYLOAD, code_verifier: "a".repeat(42) }, { ...PAYLOAD, code_verifier: "a".repeat(129) },
  { ...PAYLOAD, code_verifier: "a".repeat(42) + "+" }, { ...PAYLOAD, code: 1 }]) {
  test(`deny malformed/extended input ${JSON.stringify(value).slice(0, 90)}`, async () => {
    await failure(fixture(), request({ body: JSON.stringify(value) }), 400, "invalid_request");
  });
}
test("invalid JSON and oversize streams are bounded", async () => {
  for (const body of ["{", " ".repeat(2049), JSON.stringify({ ...PAYLOAD, pad: "x".repeat(2100) })]) {
    await failure(fixture(), request({ body }), 400, "invalid_request");
  }
});
test("missing configuration does not use external services", async () => {
  const f = fixture();
  const response = await f.run(request(), {});
  assert.equal(response.status, 503);
  assert.equal(f.calls.length, 0);
});

for (const change of [ { expires_in: undefined }, { expires_in: "28800" }, { expires_in: 0 },
  { expires_in: -1 }, { expires_in: 28801 }, { expires_in: 10.5 },
  { access_token: `ghp_${"A".repeat(36)}` }, { access_token: `ghs_${"A".repeat(36)}` },
  { access_token: "long-lived-opaque-token" }, { token_type: "mac" }, { token_type: null },
  { error: "bad_verification_code" }, { scope: "repo" }]) {
  test(`reject non-short-lived GitHub App token ${JSON.stringify(change)}`, async () => {
    await failure(fixture({ token: { ...TOKEN, ...change } }), request(), 403, "short_lived_app_token_required", 1);
  });
}
for (const user of [{ ...USER, id: 1 }, { ...USER, id: String(POLICY.userId) }, { ...USER, type: "Organization" }]) {
  test(`deny wrong numeric user ${JSON.stringify(user)}`, async () => {
    await failure(fixture({ user }), request(), 403, "identity_not_allowed", 2);
  });
}
for (const repo of [ { ...REPO, id: 1 }, { ...REPO, id: String(POLICY.repoId) },
  { ...REPO, private: false }, { ...REPO, private: "true" }, { ...REPO, private: undefined },
  { ...REPO, has_pages: true }, { ...REPO, has_pages: undefined }, { ...REPO, has_pages: 0 },
  { ...REPO, owner: { ...REPO.owner, id: 1 } },
  { ...REPO, owner: { ...REPO.owner, id: String(POLICY.userId) } },
  { ...REPO, owner: { ...REPO.owner, login: "someoneelse" } },
  { ...REPO, owner: { ...REPO.owner, type: "Organization" } }, { ...REPO, owner: undefined } ]) {
  test(`deny wrong/private/pages repo ${JSON.stringify(repo)}`, async () => {
    await failure(fixture({ repo }), request(), 403, "repository_not_allowed", 3);
  });
}
test("refresh is discarded even when present; absence does not change bounded access expiry", async () => {
  const { refresh_token, refresh_token_expires_in, ...token } = TOKEN;
  const response = await fixture({ token }).run();
  assert.equal(response.status, 200);
  const text = await response.text();
  assert.ok(!text.includes("refresh"));
  assert.ok(!text.includes(SECRET));
});
for (const index of [0, 1, 2]) {
  test(`GitHub redirect at stage ${index} is rejected, never followed`, async () => {
    const responses = [];
    responses[index] = new Response(SECRET + REFRESH, { status: 302, headers: { Location: "https://evil.invalid" } });
    await failure(fixture({ responses }), request(), 502, "github_rejected", index + 1);
  });
}
test("HTTP errors, invalid content type, invalid JSON and oversize upstream do not leak", async () => {
  for (const response of [json({ secret: SECRET, access_token: ACCESS }, 401),
    new Response(SECRET + ACCESS),
    new Response(SECRET, { headers: { "Content-Type": "application/json" } }),
    new Response(" ".repeat(65537), { headers: { "Content-Type": "application/json" } })]) {
    const f = fixture({ responses: [response] });
    const result = await f.run();
    assert.equal(result.status, 502);
    const text = await result.text();
    for (const privateValue of [SECRET, ACCESS, REFRESH, PAYLOAD.code, PAYLOAD.code_verifier]) {
      assert.ok(!text.includes(privateValue));
    }
    assert.equal(f.calls.length, 1);
  }
});
test("exceptions containing secrets are replaced with a generic error", async () => {
  const response = await createWorker(async () => { throw new Error(SECRET + ACCESS); }).fetch(request(), ENV);
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: "exchange_failed" });
});
test("expiry is reduced by elapsed validation time, expired tokens cannot be released", async () => {
  let tick = 0;
  const f = fixture({ token: { ...TOKEN, expires_in: 10 }, now: () => tick++ === 0 ? 0 : 6000 });
  await failure(f, request(), 403, "token_expired", 3);
});
