/**
 * Standalone transport, not an authentication flow or a ledger schema validator.
 * Supply a user access token obtained by a separately audited authorization flow.
 * The provider must keep it in memory only; never use local/session storage, URLs,
 * logs, or repository files. This module never persists credentials or vault data.
 * Every operation revalidates identity and repository metadata before accessing
 * data. There is no arbitrary URL/path/ref option and no automatic retry/merge.
 */
const API_ORIGIN = "https://api.github.com";
const OWNER_LOGIN = "Dicky818";
const REPOSITORY = "Dicky818/valuable-items-ledger-data";
const OWNER_ID = 285134635;
const REPOSITORY_ID = 1487713996;
const BRANCH = "main";
const REPO_PATH = `/repos/${REPOSITORY}`;
const LEDGER_PATH = "ledger.json";
const SHA_PATTERN = /^[a-f0-9]{40}$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const EXTENSIONS = [
  "jpg",
  "jpeg",
  "png",
  "webp",
  "gif",
  "heic",
  "heif",
  "avif",
  "tif",
  "tiff",
  "bmp",
  "pdf",
] as const;
const CONTROL_LIMIT = 64 * 1024;
const INLINE_LIMIT = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_JSON_DEPTH = 64;
const MAX_JSON_NODES = 100_000;

export const GITHUB_VAULT_LIMITS = Object.freeze({
  ledgerBytes: 4 * 1024 * 1024,
  attachmentBytes: 10 * 1024 * 1024,
});

export type GithubVaultErrorCode =
  | "unauthenticated"
  | "forbidden"
  | "not-found"
  | "conflict"
  | "invalid-argument"
  | "invalid-repository"
  | "unsafe-response"
  | "too-large"
  | "invalid-json"
  | "integrity"
  | "network"
  | "http";

const ERROR_MESSAGES: Record<GithubVaultErrorCode, string> = {
  unauthenticated: "GitHub 使用者授權不存在或已失效。",
  forbidden: "GitHub 不允許此操作。",
  "not-found": "GitHub 資源不存在或不可存取。",
  conflict: "資料版本衝突；未覆蓋遠端資料，請重新讀取並由使用者處理。",
  "invalid-argument": "傳輸參數不符合安全限制。",
  "invalid-repository": "GitHub owner 或私密資料庫設定驗證失敗。",
  "unsafe-response": "拒絕非預期、跨域或重新導向的 GitHub 回應。",
  "too-large": "資料超出傳輸大小限制。",
  "invalid-json": "帳本必須是合理大小的純 JSON 物件。",
  integrity: "GitHub 檔案內容與版本或附件雜湊不符。",
  network: "GitHub 請求未完成；請重新讀取後確認遠端狀態。",
  http: "GitHub 請求失敗。",
};

/** Errors deliberately omit response bodies, request URLs, and underlying causes. */
export class GithubVaultError extends Error {
  constructor(
    public readonly code: GithubVaultErrorCode,
    public readonly status?: number
  ) {
    super(ERROR_MESSAGES[code]);
    this.name = "GithubVaultError";
  }
}

export interface GithubVaultOptions {
  /** Must return a normally authorized user credential kept only in memory. */
  getAccessToken: () => string | undefined;
  /** Optional independently trusted immutable owner ID, not a fetched URL field. */
  expectedOwnerId?: number;
  /** Injection seam for tests; production callers should use the default fetch. */
  fetch?: typeof globalThis.fetch;
}

export interface GithubVaultIdentity {
  ownerId: number;
  login: typeof OWNER_LOGIN;
  repository: typeof REPOSITORY;
}

export interface GithubLedgerVersion {
  value: Record<string, unknown>;
  sha: string;
}

export type GithubVaultAttachmentExtension = (typeof EXTENSIONS)[number];

export interface GithubVaultTransport {
  verify(): Promise<GithubVaultIdentity>;
  readLedger(): Promise<GithubLedgerVersion>;
  /** null explicitly means create-only; an existing file requires its read SHA. */
  writeLedger(
    value: Record<string, unknown>,
    expectedSha: string | null
  ): Promise<{ sha: string }>;
  readAttachment(
    hash: string,
    extension?: GithubVaultAttachmentExtension
  ): Promise<{ bytes: Uint8Array; sha: string }>;
  /** SHA-256 content-addressed, create-only; never replaces an attachment. */
  writeAttachment(
    bytes: Uint8Array,
    extension?: GithubVaultAttachmentExtension
  ): Promise<{ hash: string; sha: string }>;
  /** Prevents future requests and aborts in-flight requests. Does not own login. */
  dispose(): void;
}

type JsonRecord = Record<string, unknown>;
type FileMetadata = {
  sha: string;
  size: number;
  encoding: string;
  content: string;
};

function fail(code: GithubVaultErrorCode, status?: number): never {
  throw new GithubVaultError(code, status);
}

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isOwnerId(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function attachmentPath(
  hash: string,
  extension?: GithubVaultAttachmentExtension
) {
  if (
    typeof hash !== "string" ||
    !HASH_PATTERN.test(hash) ||
    (extension !== undefined && !EXTENSIONS.includes(extension))
  )
    fail("invalid-argument");
  return `attachments/${hash}${extension === undefined ? "" : `.${extension}`}`;
}

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return fail("invalid-json");
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let start = 0; start < bytes.length; start += 16_384) {
    binary += String.fromCharCode(
      ...Array.from(bytes.subarray(start, start + 16_384))
    );
  }
  return btoa(binary);
}

function base64ToBytes(content: string, limit: number): Uint8Array {
  // GitHub wraps base64 in newlines; reject all other non-base64 characters.
  const compact = content.replace(/[\r\n]/g, "");
  if (compact.length > Math.ceil(limit / 3) * 4) fail("too-large");
  if (
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      compact
    )
  ) {
    fail("unsafe-response");
  }
  try {
    const binary = atob(compact);
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    if (bytes.length > limit) fail("too-large");
    if (bytesToBase64(bytes) !== compact) fail("unsafe-response");
    return bytes;
  } catch (error) {
    if (error instanceof GithubVaultError) throw error;
    return fail("unsafe-response");
  }
}

async function digest(bytes: Uint8Array, algorithm: "SHA-1" | "SHA-256") {
  // Copy to an ArrayBuffer-backed view for browser Web Crypto and TS 5.9.
  const hash = await globalThis.crypto.subtle.digest(
    algorithm,
    new Uint8Array(bytes)
  );
  return Array.from(new Uint8Array(hash), byte =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

async function gitBlobSha(bytes: Uint8Array) {
  const header = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const blob = new Uint8Array(header.length + bytes.length);
  blob.set(header);
  blob.set(bytes, header.length);
  return digest(blob, "SHA-1");
}

/** Clone only plain JSON data without invoking getters or toJSON hooks. */
function encodeLedger(value: unknown): Uint8Array {
  const active = new WeakSet<object>();
  let nodes = 0;
  let stringBytes = 0;
  const encoder = new TextEncoder();
  const limit = GITHUB_VAULT_LIMITS.ledgerBytes;
  function countString(text: string) {
    if (text.length > limit) fail("too-large");
    stringBytes += encoder.encode(text).length;
    if (stringBytes > limit) fail("too-large");
  }
  function clone(input: unknown, depth: number): unknown {
    if (++nodes > MAX_JSON_NODES || depth > MAX_JSON_DEPTH)
      fail("invalid-json");
    if (input === null || typeof input === "boolean") return input;
    if (typeof input === "string") {
      countString(input);
      return input;
    }
    if (typeof input === "number" && Number.isFinite(input)) return input;
    if (typeof input !== "object" || input === null || active.has(input))
      fail("invalid-json");
    const array = Array.isArray(input);
    const prototype = Object.getPrototypeOf(input);
    if (
      prototype !== (array ? Array.prototype : Object.prototype) &&
      !(prototype === null && !array)
    ) {
      fail("invalid-json");
    }
    if (Object.getOwnPropertySymbols(input).length) fail("invalid-json");
    active.add(input);
    let result: unknown;
    if (array) {
      if (
        input.length > MAX_JSON_NODES ||
        Object.keys(input).length !== input.length
      )
        fail("invalid-json");
      result = Array.from({ length: input.length }, (_, index) => {
        const descriptor = Object.getOwnPropertyDescriptor(
          input,
          String(index)
        );
        if (!descriptor || !("value" in descriptor)) fail("invalid-json");
        return clone(descriptor.value, depth + 1);
      });
    } else {
      const record: JsonRecord = Object.create(null);
      for (const key of Object.keys(input)) {
        countString(key);
        const descriptor = Object.getOwnPropertyDescriptor(input, key);
        if (!descriptor || !("value" in descriptor)) fail("invalid-json");
        record[key] = clone(descriptor.value, depth + 1);
      }
      result = record;
    }
    active.delete(input);
    return result;
  }
  try {
    if (!isRecord(value)) fail("invalid-json");
    const bytes = encoder.encode(JSON.stringify(clone(value, 0)));
    if (bytes.length > limit) fail("too-large");
    return bytes;
  } catch (error) {
    if (error instanceof GithubVaultError) throw error;
    return fail("invalid-json");
  }
}

/** All routes are constructed here from constants and locally validated hashes. */
export function createGithubVaultTransport(
  options: GithubVaultOptions
): GithubVaultTransport {
  if (
    typeof options.getAccessToken !== "function" ||
    (options.expectedOwnerId !== undefined &&
      options.expectedOwnerId !== OWNER_ID)
  )
    fail("invalid-argument");
  let tokenProvider: GithubVaultOptions["getAccessToken"] | undefined =
    options.getAccessToken;
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const pending = new Set<AbortController>();

  function accessToken() {
    let token: string | undefined;
    try {
      token = tokenProvider?.();
    } catch {
      fail("unauthenticated");
    }
    if (typeof token !== "string" || !/^[A-Za-z0-9_.-]{1,4096}$/.test(token))
      fail("unauthenticated");
    return token;
  }

  async function request(
    path: string,
    token: string,
    limit: number,
    accept = "application/vnd.github+json",
    body?: string
  ): Promise<Uint8Array> {
    if (!tokenProvider) fail("unauthenticated");
    const url = new URL(path, API_ORIGIN);
    if (
      url.origin !== API_ORIGIN ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !(
        path === "/user" ||
        path === REPO_PATH ||
        path === `${REPO_PATH}/contents/${LEDGER_PATH}` ||
        new RegExp(
          `^${REPO_PATH}/contents/attachments/[a-f0-9]{64}(?:\\.(?:${EXTENSIONS.join("|")}))?$`
        ).test(path)
      )
    )
      fail("invalid-argument");
    // Only an internally constructed fixed ref query, never token/user metadata.
    if (body === undefined && path.startsWith(`${REPO_PATH}/contents/`))
      url.searchParams.set("ref", BRANCH);
    const controller = new AbortController();
    pending.add(controller);
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const response = await fetchImpl(url.href, {
        method: body === undefined ? "GET" : "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: accept,
          "X-GitHub-Api-Version": "2022-11-28",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body,
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
        mode: "cors",
        signal: controller.signal,
      });
      if (
        response.redirected ||
        (response.url && response.url !== url.href) ||
        ["opaque", "opaqueredirect", "error"].includes(response.type) ||
        (response.status >= 300 && response.status < 400)
      )
        fail("unsafe-response");
      if (!response.ok) {
        if (response.status === 409 || response.status === 422)
          fail("conflict", response.status);
        if (response.status === 401) fail("unauthenticated", response.status);
        if (response.status === 403) fail("forbidden", response.status);
        if (response.status === 404) fail("not-found", response.status);
        fail("http", response.status);
      }
      const length = response.headers.get("Content-Length");
      if (
        length !== null &&
        (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length)))
      )
        fail("unsafe-response");
      if (length !== null && Number(length) > limit) fail("too-large");
      if (!response.body) fail("unsafe-response");
      reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const chunk = await reader.read();
        if (controller.signal.aborted || !tokenProvider) fail("network");
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > limit) fail("too-large");
        chunks.push(chunk.value);
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return bytes;
    } catch (error) {
      if (error instanceof GithubVaultError) throw error;
      return fail("network");
    } finally {
      controller.abort();
      if (reader) {
        try {
          await reader.cancel();
        } catch {
          /* Cancellation must not mask the safe error. */
        }
        reader.releaseLock();
      }
      clearTimeout(timeout);
      pending.delete(controller);
    }
  }

  async function verifyWithToken(token: string): Promise<GithubVaultIdentity> {
    const user = parseJson(await request("/user", token, CONTROL_LIMIT));
    if (
      !isRecord(user) ||
      typeof user.login !== "string" ||
      user.login.toLowerCase() !== OWNER_LOGIN.toLowerCase() ||
      !isOwnerId(user.id) ||
      user.id !== OWNER_ID
    )
      fail("invalid-repository");
    const repo = parseJson(await request(REPO_PATH, token, CONTROL_LIMIT));
    if (
      !isRecord(repo) ||
      repo.private !== true ||
      repo.has_pages !== false ||
      repo.id !== REPOSITORY_ID ||
      repo.full_name !== REPOSITORY ||
      !isRecord(repo.owner) ||
      repo.owner.id !== user.id ||
      typeof repo.owner.login !== "string" ||
      repo.owner.login.toLowerCase() !== OWNER_LOGIN.toLowerCase()
    )
      fail("invalid-repository");
    return { ownerId: user.id, login: OWNER_LOGIN, repository: REPOSITORY };
  }

  async function readFile(path: string, limit: number, token: string) {
    const route = `${REPO_PATH}/contents/${path}`;
    const metadata = parseJson(
      await request(
        route,
        token,
        Math.ceil(Math.min(limit, INLINE_LIMIT) / 3) * 4 + CONTROL_LIMIT,
        "application/vnd.github.object+json"
      )
    );
    if (
      !isRecord(metadata) ||
      metadata.type !== "file" ||
      metadata.path !== path ||
      typeof metadata.sha !== "string" ||
      !SHA_PATTERN.test(metadata.sha) ||
      !Number.isSafeInteger(metadata.size) ||
      (metadata.size as number) < 0 ||
      typeof metadata.encoding !== "string" ||
      typeof metadata.content !== "string"
    )
      fail("unsafe-response");
    const file = metadata as unknown as FileMetadata;
    if (file.size > limit) fail("too-large");
    let bytes: Uint8Array;
    if (file.encoding === "base64" && file.size <= INLINE_LIMIT) {
      bytes = base64ToBytes(file.content, limit);
    } else if (file.encoding === "none" && file.content === "") {
      // Never follow download_url, git_url, _links, or a server-supplied URL/ref.
      // Private raw uses the SAME authenticated api.github.com contents route.
      bytes = await request(
        route,
        token,
        limit,
        "application/vnd.github.raw+json"
      );
    } else {
      fail("unsafe-response");
    }
    // Raw reads can race with an update; verify the original blob SHA before
    // returning a version. Do not return new bytes paired with an old SHA.
    if (bytes.length !== file.size || (await gitBlobSha(bytes)) !== file.sha)
      fail("integrity");
    return { bytes, sha: file.sha };
  }

  async function writeFile(
    path: string,
    bytes: Uint8Array,
    expectedSha: string | null,
    token: string
  ) {
    const payload = JSON.stringify({
      message:
        path === LEDGER_PATH
          ? "Update private ledger"
          : "Add private attachment",
      content: bytesToBase64(bytes),
      branch: BRANCH,
      ...(expectedSha === null ? {} : { sha: expectedSha }),
    });
    const result = parseJson(
      await request(
        `${REPO_PATH}/contents/${path}`,
        token,
        CONTROL_LIMIT,
        "application/vnd.github+json",
        payload
      )
    );
    if (
      !isRecord(result) ||
      !isRecord(result.content) ||
      result.content.type !== "file" ||
      result.content.path !== path ||
      typeof result.content.sha !== "string" ||
      !SHA_PATTERN.test(result.content.sha)
    )
      fail("unsafe-response");
    if ((await gitBlobSha(bytes)) !== result.content.sha) fail("integrity");
    return { sha: result.content.sha };
  }

  return {
    async verify() {
      return verifyWithToken(accessToken());
    },
    async readLedger() {
      const token = accessToken();
      await verifyWithToken(token);
      const file = await readFile(
        LEDGER_PATH,
        GITHUB_VAULT_LIMITS.ledgerBytes,
        token
      );
      const value = parseJson(file.bytes);
      if (!isRecord(value)) fail("invalid-json");
      // Apply the same bounded plain-object/depth checks to imported JSON.
      encodeLedger(value);
      return { value, sha: file.sha };
    },
    async writeLedger(value, expectedSha) {
      if (
        expectedSha !== null &&
        (typeof expectedSha !== "string" || !SHA_PATTERN.test(expectedSha))
      )
        fail("invalid-argument");
      const bytes = encodeLedger(value);
      const token = accessToken();
      await verifyWithToken(token);
      return writeFile(LEDGER_PATH, bytes, expectedSha, token);
    },
    async readAttachment(hash, extension) {
      const path = attachmentPath(hash, extension);
      const token = accessToken();
      await verifyWithToken(token);
      const file = await readFile(
        path,
        GITHUB_VAULT_LIMITS.attachmentBytes,
        token
      );
      if ((await digest(file.bytes, "SHA-256")) !== hash) fail("integrity");
      return file;
    },
    async writeAttachment(input, extension) {
      if (!(input instanceof Uint8Array)) fail("invalid-argument");
      if (input.byteLength > GITHUB_VAULT_LIMITS.attachmentBytes)
        fail("too-large");
      const bytes = new Uint8Array(input); // Snapshot mutable caller-owned bytes.
      const hash = await digest(bytes, "SHA-256");
      const path = attachmentPath(hash, extension);
      const token = accessToken();
      await verifyWithToken(token);
      const result = await writeFile(path, bytes, null, token);
      return { hash, sha: result.sha };
    },
    dispose() {
      tokenProvider = undefined;
      pending.forEach(controller => controller.abort());
    },
  };
}
