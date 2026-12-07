// Standalone Web Fetch API handler. No ledger, storage, logging, or refresh flow.
import { POLICY } from "./policy.mjs";
export { POLICY } from "./policy.mjs";

const MAX_REQUEST_BYTES = 2048;
const MAX_UPSTREAM_BYTES = 65536;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const CODE = /^[A-Za-z0-9_-]{1,256}$/;
const SHORT_USER_TOKEN = /^ghu_[A-Za-z0-9]{16,255}$/;

class Failure extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function reply(status, value, allowOrigin) {
  const headers = new Headers({
    "Cache-Control": "no-store",
    Pragma: "no-cache",
    "X-Content-Type-Options": "nosniff",
    Vary: "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
  });
  if (allowOrigin) headers.set("Access-Control-Allow-Origin", POLICY.origin);
  if (status === 204) {
    headers.set("Access-Control-Allow-Methods", "POST");
    headers.set("Access-Control-Allow-Headers", "Content-Type");
    return new Response(null, { status, headers });
  }
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(value), { status, headers });
}

async function limitedJson(response, limit, status, code) {
  const declared = response.headers.get("Content-Length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > limit)) {
    throw new Failure(status, code);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Failure(status, code);
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw new Failure(status, code);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("invalid_object");
    }
    return value;
  } catch {
    throw new Failure(status, code);
  }
}

async function githubJson(fetchImpl, url, init) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetchImpl(url, {
      ...init,
      redirect: "manual",
      cache: "no-store",
      signal: controller.signal,
    });
    // Reject redirects, including same-host redirects, without following them.
    if (response.status !== 200) throw new Failure(502, "github_rejected");
    const type = response.headers.get("Content-Type") || "";
    if (!/^application\/(?:json|[A-Za-z0-9.-]+\+json)(?:\s*;|$)/i.test(type)) {
      throw new Failure(502, "invalid_github_response");
    }
    return await limitedJson(response, MAX_UPSTREAM_BYTES, 502, "invalid_github_response");
  } finally {
    clearTimeout(timeout);
  }
}

function apiHeaders(token) {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "valuable-items-ledger-github-login",
  };
}

// Dependency injection is solely for synthetic tests; production uses global fetch.
export function createWorker(fetchImpl = globalThis.fetch, now = Date.now) {
  return {
    async fetch(request, env) {
      const allowed = request.headers.get("Origin") === POLICY.origin;
      if (!allowed) return reply(403, { error: "origin_not_allowed" }, false);
      try {
        const url = new URL(request.url);
        if (url.pathname !== "/exchange" || url.search || url.hash) {
          throw new Failure(404, "not_found");
        }
        if (request.method === "OPTIONS") {
          const method = request.headers.get("Access-Control-Request-Method");
          const headers = (request.headers.get("Access-Control-Request-Headers") || "")
            .split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
          if (method !== "POST" || headers.length !== 1 || headers[0] !== "content-type") {
            throw new Failure(403, "preflight_not_allowed");
          }
          return reply(204, null, true);
        }
        if (request.method !== "POST") throw new Failure(405, "method_not_allowed");
        if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get("Content-Type") || "")) {
          throw new Failure(415, "json_required");
        }
        const input = await limitedJson(request, MAX_REQUEST_BYTES, 400, "invalid_request");
        const keys = Object.keys(input);
        if (keys.length !== 2 || !keys.includes("code") || !keys.includes("code_verifier") ||
            typeof input.code !== "string" || !CODE.test(input.code) ||
            typeof input.code_verifier !== "string" || !VERIFIER.test(input.code_verifier)) {
          throw new Failure(400, "invalid_request");
        }
        if (!env || typeof env.GITHUB_CLIENT_ID !== "string" ||
            !/^[A-Za-z0-9._-]{1,200}$/.test(env.GITHUB_CLIENT_ID) ||
            typeof env.GITHUB_CLIENT_SECRET !== "string" ||
            !/^[A-Za-z0-9_-]{1,256}$/.test(env.GITHUB_CLIENT_SECRET)) {
          throw new Failure(503, "not_configured");
        }
        const started = now();
        let tokenResponse = await githubJson(fetchImpl, POLICY.tokenEndpoint, {
          method: "POST",
          headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: env.GITHUB_CLIENT_ID,
            client_secret: env.GITHUB_CLIENT_SECRET,
            code: input.code,
            code_verifier: input.code_verifier,
            redirect_uri: POLICY.redirectUri,
          }).toString(),
        });
        const { access_token: token, token_type: type, expires_in: expires } = tokenResponse;
        const tokenError = Boolean(tokenResponse.error);
        const nonAppScope = tokenResponse.scope !== undefined && tokenResponse.scope !== "";
        // Refresh token and all other GitHub fields are deliberately not forwarded or stored.
        tokenResponse = null;
        if (tokenError || nonAppScope || typeof token !== "string" || !SHORT_USER_TOKEN.test(token) ||
            typeof type !== "string" || type.toLowerCase() !== "bearer" ||
            !Number.isSafeInteger(expires) || expires <= 0 || expires > POLICY.maxTokenSeconds) {
          throw new Failure(403, "short_lived_app_token_required");
        }
        const user = await githubJson(fetchImpl, POLICY.userEndpoint, {
          method: "GET", headers: apiHeaders(token),
        });
        if (user.id !== POLICY.userId || user.type !== "User") {
          throw new Failure(403, "identity_not_allowed");
        }
        const repo = await githubJson(fetchImpl, POLICY.repoEndpoint, {
          method: "GET", headers: apiHeaders(token),
        });
        if (repo.id !== POLICY.repoId || repo.owner?.id !== POLICY.userId ||
            typeof repo.owner?.login !== "string" || repo.owner.login.toLowerCase() !== POLICY.ownerLogin ||
            repo.owner?.type !== "User" || repo.private !== true || repo.has_pages !== false) {
          throw new Failure(403, "repository_not_allowed");
        }
        const remaining = Math.floor(expires - Math.max(0, now() - started) / 1000) - 5;
        if (remaining <= 0) throw new Failure(403, "token_expired");
        return reply(200, { access_token: token, token_type: "bearer", expires_in: remaining }, true);
      } catch (error) {
        // Never return/log upstream bodies, exception messages, codes, tokens, or secrets.
        return reply(error instanceof Failure ? error.status : 502,
          { error: error instanceof Failure ? error.code : "exchange_failed" }, true);
      }
    },
  };
}

export default createWorker();
