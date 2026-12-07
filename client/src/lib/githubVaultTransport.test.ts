import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createGithubVaultTransport,
  GithubVaultError,
  GITHUB_VAULT_LIMITS,
  type GithubVaultAttachmentExtension,
} from "./githubVaultTransport";

// Public pinned identity plus entirely synthetic payloads/credentials.
// Every transport is injected with a mock; unexpected requests throw, never fetch.
const ORIGIN = "https://api.github.com";
const REPO = "/repos/Dicky818/valuable-items-ledger-data";
const TOKEN = "synthetic_memory_only_test_credential";
const OWNER_ID = 285134635;
const REPO_ID = 1487713996;
const PREVIOUS_SHA = "a".repeat(40);
const USER = { id: OWNER_ID, login: "Dicky818" };
const METADATA = {
  id: REPO_ID,
  full_name: "Dicky818/valuable-items-ledger-data",
  private: true,
  has_pages: false,
  owner: { id: OWNER_ID, login: "Dicky818" },
};
const encoder = new TextEncoder();
const encode = (value: unknown) => encoder.encode(JSON.stringify(value));
const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
const blobSha = (bytes: Uint8Array) =>
  createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
const jsonResponse = (value: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(value), {
    status: 200,
    ...init,
    headers: { "Content-Type": "application/json", ...init.headers },
  });
const ledgerBytes = encode({
  format: "synthetic-test-only",
  items: [{ id: 1, name: "測試帳本" }],
});

function fileResponse(
  bytes: Uint8Array,
  path = "ledger.json",
  overrides: Record<string, unknown> = {}
) {
  return jsonResponse({
    type: "file",
    path,
    size: bytes.length,
    sha: blobSha(bytes),
    encoding: "base64",
    content: Buffer.from(bytes).toString("base64"),
    ...overrides,
  });
}
function writeResponse(bytes: Uint8Array, path = "ledger.json") {
  return jsonResponse(
    { content: { type: "file", path, sha: blobSha(bytes) } },
    { status: 201 }
  );
}
function responses(...queue: Response[]) {
  const fetchMock = vi.fn<typeof globalThis.fetch>(async () => {
    const response = queue.shift();
    if (!response)
      throw new Error("Unexpected mock request; real networking is prohibited");
    return response;
  });
  const transport = createGithubVaultTransport({
    getAccessToken: () => TOKEN,
    fetch: fetchMock,
  });
  return { transport, fetchMock };
}
function authorized(...queue: Response[]) {
  return responses(jsonResponse(USER), jsonResponse(METADATA), ...queue);
}
function responseWithUrl(response: Response, url: string, redirected = false) {
  Object.defineProperties(response, {
    url: { value: url },
    redirected: { value: redirected },
  });
  return response;
}
function streamResponse(chunks: Uint8Array[], headers?: HeadersInit) {
  const cancel = vi.fn();
  let index = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) controller.enqueue(chunks[index++]);
      else controller.close();
    },
    cancel,
  });
  return { response: new Response(body, { headers }), cancel };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("GitHub vault identity and fixed repository", () => {
  it("pins both immutable IDs and validates login/privacy/Pages before data reads", async () => {
    const { transport, fetchMock } = authorized(fileResponse(ledgerBytes));
    await expect(transport.readLedger()).resolves.toEqual({
      value: JSON.parse(new TextDecoder().decode(ledgerBytes)),
      sha: blobSha(ledgerBytes),
    });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${ORIGIN}/user`,
      `${ORIGIN}${REPO}`,
      `${ORIGIN}${REPO}/contents/ledger.json?ref=main`,
    ]);
  });

  it("verifies identity standalone and allows GitHub's case-insensitive login", async () => {
    const { transport, fetchMock } = responses(
      jsonResponse({ ...USER, login: "dicky818" }),
      jsonResponse(METADATA)
    );
    await expect(transport.verify()).resolves.toEqual({
      ownerId: OWNER_ID,
      login: "Dicky818",
      repository: "Dicky818/valuable-items-ledger-data",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    { ...USER, login: "another-user" },
    { ...USER, id: OWNER_ID + 1 },
    { ...USER, id: String(OWNER_ID) },
    { ...USER, id: null },
    {},
    [],
  ])(
    "rejects untrusted /user identity before requesting repo: %j",
    async user => {
      const { transport, fetchMock } = responses(jsonResponse(user));
      await expect(transport.readLedger()).rejects.toMatchObject({
        code: "invalid-repository",
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    { private: false },
    { private: "true" },
    { private: undefined },
    { has_pages: true },
    { has_pages: undefined },
    { has_pages: 0 },
    { id: REPO_ID + 1 },
    { id: String(REPO_ID) },
    { full_name: "Dicky818/other-repository" },
    { full_name: "https://evil.invalid/repo" },
    { owner: { id: OWNER_ID + 1, login: "Dicky818" } },
    { owner: { id: OWNER_ID, login: "another-user" } },
    { owner: null },
  ])(
    "rejects unsafe repo metadata without accessing contents: %j",
    async overrides => {
      const { transport, fetchMock } = responses(
        jsonResponse(USER),
        jsonResponse({ ...METADATA, ...overrides })
      );
      await expect(
        transport.writeLedger({ synthetic: true }, PREVIOUS_SHA)
      ).rejects.toMatchObject({ code: "invalid-repository" });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    }
  );

  it("rejects attempts to configure a different owner", () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>();
    expect(() =>
      createGithubVaultTransport({
        getAccessToken: () => TOKEN,
        fetch: fetchMock,
        expectedOwnerId: OWNER_ID + 1,
      })
    ).toThrow(GithubVaultError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not cache verification across operations and rechecks a changed repository", async () => {
    const { transport, fetchMock } = responses(
      jsonResponse(USER),
      jsonResponse(METADATA),
      fileResponse(ledgerBytes),
      jsonResponse(USER),
      jsonResponse({ ...METADATA, private: false })
    );
    await transport.readLedger();
    await expect(transport.readLedger()).rejects.toMatchObject({
      code: "invalid-repository",
    });
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });
});

describe("GitHub vault request boundary and memory-only credentials", () => {
  it("sends credentials only as Authorization and disables cache/cookies/referrer/redirects", async () => {
    const { transport, fetchMock } = authorized(fileResponse(ledgerBytes));
    await transport.readLedger();
    for (const [input, init] of fetchMock.mock.calls) {
      const url = new URL(String(input));
      expect(url.origin).toBe(ORIGIN);
      expect(url.username + url.password + url.hash).toBe("");
      expect(Array.from(url.searchParams.entries())).toEqual(
        url.pathname.includes("/contents/") ? [["ref", "main"]] : []
      );
      expect(String(input)).not.toContain(TOKEN);
      expect(init).toMatchObject({
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
        mode: "cors",
      });
      expect(new Headers(init?.headers).get("Authorization")).toBe(
        `Bearer ${TOKEN}`
      );
      expect(new Headers(init?.headers).get("X-GitHub-Api-Version")).toBe(
        "2022-11-28"
      );
    }
  });

  it.each([
    undefined,
    "",
    "bad\r\nInjected: value",
    "token?query",
    "x".repeat(4097),
  ])(
    "rejects malformed or missing memory credentials before fetch",
    async token => {
      const fetchMock = vi.fn<typeof globalThis.fetch>();
      const transport = createGithubVaultTransport({
        getAccessToken: () => token,
        fetch: fetchMock,
      });
      await expect(transport.verify()).rejects.toMatchObject({
        code: "unauthenticated",
      });
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it("sanitizes exceptions from credential provider", async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>();
    const transport = createGithubVaultTransport({
      getAccessToken: () => {
        throw new Error(TOKEN);
      },
      fetch: fetchMock,
    });
    await expect(transport.verify()).rejects.toMatchObject({
      code: "unauthenticated",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never reads or writes browser storage and allows a changed in-memory token", async () => {
    const storage = {
      getItem: vi.fn(() => {
        throw new Error("Storage must not be used");
      }),
      setItem: vi.fn(() => {
        throw new Error("Storage must not be used");
      }),
    };
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("sessionStorage", storage);
    let token: string | undefined = TOKEN;
    const queue = [
      jsonResponse(USER),
      jsonResponse(METADATA),
      jsonResponse(USER),
      jsonResponse(METADATA),
    ];
    const fetchMock = vi.fn<typeof globalThis.fetch>(
      async () => queue.shift()!
    );
    const transport = createGithubVaultTransport({
      getAccessToken: () => token,
      fetch: fetchMock,
    });
    await transport.verify();
    token = "synthetic_rotated_credential";
    await transport.verify();
    expect(
      new Headers(fetchMock.mock.calls[2][1]?.headers).get("Authorization")
    ).toBe(`Bearer ${token}`);
    token = undefined;
    await expect(transport.verify()).rejects.toMatchObject({
      code: "unauthenticated",
    });
    expect(storage.getItem).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it.each([
    ["https://evil.invalid/user", false],
    [`${ORIGIN}/different`, false],
    [`${ORIGIN}/user?access_token=${TOKEN}`, false],
    [`${ORIGIN}/user`, true],
    ["http://api.github.com/user", false],
    ["https://api.github.com.evil.invalid/user", false],
  ] as const)(
    "rejects redirected or unexpected response URL %s",
    async (url, redirected) => {
      const { transport, fetchMock } = responses(
        responseWithUrl(jsonResponse(USER), url, redirected)
      );
      await expect(transport.verify()).rejects.toMatchObject({
        code: "unsafe-response",
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  );

  it("accepts an exact API response URL", async () => {
    const { transport } = responses(
      responseWithUrl(jsonResponse(USER), `${ORIGIN}/user`),
      responseWithUrl(jsonResponse(METADATA), `${ORIGIN}${REPO}`)
    );
    await expect(transport.verify()).resolves.toHaveProperty(
      "ownerId",
      OWNER_ID
    );
  });

  it.each([301, 302, 307, 308, 304])(
    "rejects redirect/status %i without following Location",
    async status => {
      const { transport, fetchMock } = responses(
        new Response(null, {
          status,
          headers: { Location: "https://evil.invalid" },
        })
      );
      await expect(transport.verify()).rejects.toMatchObject({
        code: "unsafe-response",
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  );

  it.each(["opaque", "opaqueredirect", "error"])(
    "rejects %s responses",
    async type => {
      const response = jsonResponse(USER);
      Object.defineProperty(response, "type", { value: type });
      const { transport } = responses(response);
      await expect(transport.verify()).rejects.toMatchObject({
        code: "unsafe-response",
      });
    }
  );

  it.each([
    [401, "unauthenticated"],
    [403, "forbidden"],
    [404, "not-found"],
    [500, "http"],
  ] as const)(
    "reports HTTP %i without exposing server body",
    async (status, code) => {
      const { transport } = responses(
        jsonResponse(
          { message: TOKEN, url: "https://evil.invalid" },
          { status }
        )
      );
      const error = await transport.verify().catch(error => error);
      expect(error).toBeInstanceOf(GithubVaultError);
      expect(error).toMatchObject({ code, status });
      expect(String(error)).not.toContain(TOKEN);
      expect(String(error)).not.toContain("evil.invalid");
      expect(error.cause).toBeUndefined();
    }
  );

  it("sanitizes rejected fetch errors without retrying", async () => {
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockRejectedValue(new Error(`Rejected ${TOKEN}`));
    const transport = createGithubVaultTransport({
      getAccessToken: () => TOKEN,
      fetch: fetchMock,
    });
    const error = await transport.verify().catch(error => error);
    expect(error).toMatchObject({ code: "network" });
    expect(String(error)).not.toContain(TOKEN);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("dispose aborts pending requests and prevents further access", async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new Error(TOKEN))
          );
        })
    );
    const transport = createGithubVaultTransport({
      getAccessToken: () => TOKEN,
      fetch: fetchMock,
    });
    const pending = transport.verify();
    transport.dispose();
    await expect(pending).rejects.toMatchObject({ code: "network" });
    await expect(transport.verify()).rejects.toMatchObject({
      code: "unauthenticated",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  it("aborts requests after a bounded timeout", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof globalThis.fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new Error("Aborted"))
          );
        })
    );
    const transport = createGithubVaultTransport({
      getAccessToken: () => TOKEN,
      fetch: fetchMock,
    });
    const result = transport.verify().catch(error => error);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await result).toMatchObject({ code: "network" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("GitHub vault bounded inline and private raw reads", () => {
  it("ignores all server-supplied URLs, refs, names and links", async () => {
    const { transport, fetchMock } = authorized(
      fileResponse(ledgerBytes, "ledger.json", {
        download_url:
          "https://raw.githubusercontent.com/evil/ledger?token=synthetic",
        git_url: "https://evil.invalid",
        url: "//evil.invalid",
        name: "../../other",
        _links: { self: "https://evil.invalid" },
        ref: "untrusted-branch",
      })
    );
    await expect(transport.readLedger()).resolves.toHaveProperty(
      "sha",
      blobSha(ledgerBytes)
    );
    expect(fetchMock.mock.calls[2][0]).toBe(
      `${ORIGIN}${REPO}/contents/ledger.json?ref=main`
    );
  });

  it("reads >1MiB private contents using authenticated raw on the same API route", async () => {
    const value = { synthetic: "測".repeat(400_000) };
    const bytes = encode(value);
    expect(bytes.length).toBeGreaterThan(1024 * 1024);
    const { transport, fetchMock } = authorized(
      fileResponse(bytes, "ledger.json", {
        encoding: "none",
        content: "",
        download_url: "https://evil.invalid",
      }),
      new Response(bytes)
    );
    await expect(transport.readLedger()).resolves.toEqual({
      value,
      sha: blobSha(bytes),
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls[2][0]).toBe(fetchMock.mock.calls[3][0]);
    expect(new Headers(fetchMock.mock.calls[3][1]?.headers).get("Accept")).toBe(
      "application/vnd.github.raw+json"
    );
    expect(
      new Headers(fetchMock.mock.calls[3][1]?.headers).get("Authorization")
    ).toBe(`Bearer ${TOKEN}`);
  });

  it("checks blob SHA to detect a raw read race instead of returning stale version", async () => {
    const changed = encode({ synthetic: "different payload" });
    const { transport } = authorized(
      fileResponse(ledgerBytes, "ledger.json", {
        encoding: "none",
        content: "",
      }),
      new Response(changed)
    );
    await expect(transport.readLedger()).rejects.toMatchObject({
      code: "integrity",
    });
  });

  it("accepts GitHub newline-wrapped base64 and checks blob SHA", async () => {
    const content =
      Buffer.from(ledgerBytes)
        .toString("base64")
        .match(/.{1,10}/g)!
        .join("\n") + "\n";
    const { transport } = authorized(
      fileResponse(ledgerBytes, "ledger.json", { content })
    );
    await expect(transport.readLedger()).resolves.toHaveProperty(
      "sha",
      blobSha(ledgerBytes)
    );
  });

  it.each([
    { type: "dir" },
    { type: "symlink", target: "https://evil.invalid" },
    { path: "../../other/ledger.json" },
    { sha: "https://evil.invalid" },
    { size: -1 },
    { size: 1.5 },
    { size: "1" },
    { encoding: "utf-8" },
    { content: "@@@" },
    { content: "Zh==" },
    { content: "Zg=" },
    { encoding: "none", content: "nonempty" },
  ])("rejects malformed file metadata: %j", async overrides => {
    const { transport, fetchMock } = authorized(
      fileResponse(ledgerBytes, "ledger.json", overrides)
    );
    await expect(transport.readLedger()).rejects.toMatchObject({
      code: "unsafe-response",
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([{ sha: PREVIOUS_SHA }, { size: ledgerBytes.length + 1 }])(
    "detects inline integrity errors: %j",
    async overrides => {
      const { transport } = authorized(
        fileResponse(ledgerBytes, "ledger.json", overrides)
      );
      await expect(transport.readLedger()).rejects.toMatchObject({
        code: "integrity",
      });
    }
  );

  it("rejects oversized metadata before requesting raw", async () => {
    const { transport, fetchMock } = authorized(
      fileResponse(ledgerBytes, "ledger.json", {
        size: GITHUB_VAULT_LIMITS.ledgerBytes + 1,
        encoding: "none",
        content: "",
      })
    );
    await expect(transport.readLedger()).rejects.toMatchObject({
      code: "too-large",
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("rejects oversized raw Content-Length before reading its body", async () => {
    const { transport } = authorized(
      fileResponse(ledgerBytes, "ledger.json", {
        encoding: "none",
        content: "",
      }),
      new Response("", {
        headers: {
          "Content-Length": String(GITHUB_VAULT_LIMITS.ledgerBytes + 1),
        },
      })
    );
    await expect(transport.readLedger()).rejects.toMatchObject({
      code: "too-large",
    });
  });

  it("bounds raw streams even without Content-Length and cancels on overflow", async () => {
    const { response, cancel } = streamResponse([
      new Uint8Array(GITHUB_VAULT_LIMITS.ledgerBytes),
      new Uint8Array(1),
      new Uint8Array(1),
    ]);
    const { transport } = authorized(
      fileResponse(ledgerBytes, "ledger.json", {
        encoding: "none",
        content: "",
      }),
      response
    );
    await expect(transport.readLedger()).rejects.toMatchObject({
      code: "too-large",
    });
    expect(cancel).toHaveBeenCalled();
  });

  it("also bounds small control responses by streamed bytes", async () => {
    const { response, cancel } = streamResponse([
      new Uint8Array(64 * 1024 + 1),
      new Uint8Array(1),
    ]);
    const { transport } = responses(response);
    await expect(transport.verify()).rejects.toMatchObject({
      code: "too-large",
    });
    expect(cancel).toHaveBeenCalled();
  });

  it.each(["nonnumeric", "-1", "1e9", "999999999999999999999"])(
    "rejects malformed Content-Length %s",
    async length => {
      const { transport } = responses(
        jsonResponse(USER, { headers: { "Content-Length": length } })
      );
      await expect(transport.verify()).rejects.toMatchObject({
        code: "unsafe-response",
      });
    }
  );

  it.each(["null", "[]", '"text"', "1", "{invalid}"])(
    "rejects nonobject/malformed ledger JSON %s",
    async text => {
      const { transport } = authorized(fileResponse(encoder.encode(text)));
      await expect(transport.readLedger()).rejects.toMatchObject({
        code: "invalid-json",
      });
    }
  );

  it("rejects invalid UTF-8 instead of decoding replacement characters", async () => {
    const bytes = new Uint8Array([123, 34, 120, 34, 58, 34, 255, 34, 125]);
    const { transport } = authorized(fileResponse(bytes));
    await expect(transport.readLedger()).rejects.toMatchObject({
      code: "invalid-json",
    });
  });
});

describe("GitHub vault JSON writes and SHA optimistic concurrency", () => {
  it("updates only with supplied SHA and fixed main branch; safely serializes Unicode", async () => {
    const value = {
      synthetic: "測試",
      nested: { nullable: null },
      list: [true, 1],
    };
    const bytes = encode(value);
    const { transport, fetchMock } = authorized(writeResponse(bytes));
    await expect(transport.writeLedger(value, PREVIOUS_SHA)).resolves.toEqual({
      sha: blobSha(bytes),
    });
    const [url, init] = fetchMock.mock.calls[2];
    expect(url).toBe(`${ORIGIN}${REPO}/contents/ledger.json`);
    expect(init?.method).toBe("PUT");
    const body = JSON.parse(init!.body as string);
    expect(body).toEqual({
      message: "Update private ledger",
      branch: "main",
      sha: PREVIOUS_SHA,
      content: Buffer.from(bytes).toString("base64"),
    });
    expect(init?.body).not.toContain(TOKEN);
  });

  it("null is explicit create-only and omits sha; it is not an unconditional overwrite", async () => {
    const value = { synthetic: true };
    const { transport, fetchMock } = authorized(writeResponse(encode(value)));
    await transport.writeLedger(value, null);
    expect(
      JSON.parse(fetchMock.mock.calls[2][1]!.body as string)
    ).not.toHaveProperty("sha");
  });

  it.each([409, 422])(
    "stops on %i without fetching latest SHA or retrying an overwrite",
    async status => {
      const { transport, fetchMock } = authorized(
        jsonResponse({ message: `Conflict ${TOKEN}` }, { status })
      );
      await expect(
        transport.writeLedger({ synthetic: true }, PREVIOUS_SHA)
      ).rejects.toMatchObject({ code: "conflict", status });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(JSON.parse(fetchMock.mock.calls[2][1]!.body as string).sha).toBe(
        PREVIOUS_SHA
      );
    }
  );

  it.each([
    undefined,
    "",
    "b".repeat(39),
    "B".repeat(40),
    "../other",
    "a".repeat(40) + "?token=x",
  ])("rejects missing/malformed version before requests", async sha => {
    const { transport, fetchMock } = responses();
    await expect(
      transport.writeLedger({ synthetic: true }, sha as string)
    ).rejects.toMatchObject({ code: "invalid-argument" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    null,
    [],
    "text",
    1,
    { value: undefined },
    { value: NaN },
    { value: Infinity },
    { value: BigInt(1) },
    { value: new Date() },
    { fn: () => 1 },
  ])(
    "rejects nonobject/non-JSON updates without network calls",
    async value => {
      const { transport, fetchMock } = responses();
      await expect(
        transport.writeLedger(value as Record<string, unknown>, PREVIOUS_SHA)
      ).rejects.toMatchObject({ code: "invalid-json" });
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it("rejects cycles and deep/numerous values before networking", async () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    let deep: Record<string, unknown> = {};
    for (let i = 0; i < 70; i++) deep = { child: deep };
    for (const value of [cycle, deep, { list: Array(100_001).fill(0) }]) {
      const { transport, fetchMock } = responses();
      await expect(
        transport.writeLedger(value, PREVIOUS_SHA)
      ).rejects.toMatchObject({ code: "invalid-json" });
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });

  it("rejects accessors without invoking them or toJSON hooks", async () => {
    const getter = vi.fn(() => ({ secret: TOKEN }));
    const toJSON = vi.fn(() => ({ hidden: "payload" }));
    const accessor = Object.defineProperty({}, "value", {
      enumerable: true,
      get: getter,
    });
    for (const value of [accessor, { toJSON }]) {
      const { transport, fetchMock } = responses();
      await expect(
        transport.writeLedger(value, PREVIOUS_SHA)
      ).rejects.toMatchObject({ code: "invalid-json" });
      expect(fetchMock).not.toHaveBeenCalled();
    }
    expect(getter).not.toHaveBeenCalled();
    expect(toJSON).not.toHaveBeenCalled();
  });

  it("rejects sparse arrays and symbolic data", async () => {
    const symbol = Symbol("synthetic");
    for (const value of [{ array: new Array(3) }, { [symbol]: "hidden" }]) {
      const { transport } = responses();
      await expect(
        transport.writeLedger(value, PREVIOUS_SHA)
      ).rejects.toMatchObject({ code: "invalid-json" });
    }
  });

  it("rejects too-large JSON, including JSON escaping overhead, before requests", async () => {
    for (const value of [
      { synthetic: "x".repeat(GITHUB_VAULT_LIMITS.ledgerBytes + 1) },
      {
        synthetic: "\0".repeat(Math.floor(GITHUB_VAULT_LIMITS.ledgerBytes / 5)),
      },
    ]) {
      const { transport, fetchMock } = responses();
      await expect(
        transport.writeLedger(value, PREVIOUS_SHA)
      ).rejects.toMatchObject({ code: "too-large" });
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });

  it("preserves own __proto__ keys without prototype pollution", async () => {
    const value = JSON.parse('{"__proto__":{"synthetic":true}}');
    const { transport, fetchMock } = authorized(writeResponse(encode(value)));
    await transport.writeLedger(value, PREVIOUS_SHA);
    const body = JSON.parse(fetchMock.mock.calls[2][1]!.body as string);
    expect(JSON.parse(Buffer.from(body.content, "base64").toString())).toEqual(
      value
    );
    expect(({} as Record<string, unknown>).synthetic).toBeUndefined();
  });

  it("rejects mismatched success path/SHA rather than declaring a save complete", async () => {
    for (const result of [
      { content: { type: "file", path: "other.json", sha: PREVIOUS_SHA } },
      { content: { type: "file", path: "ledger.json", sha: PREVIOUS_SHA } },
      { content: null },
    ]) {
      const { transport } = authorized(jsonResponse(result));
      await expect(
        transport.writeLedger({ synthetic: true }, PREVIOUS_SHA)
      ).rejects.toBeInstanceOf(GithubVaultError);
    }
  });
});

describe("GitHub vault content-addressed attachments", () => {
  const bytes = encoder.encode(
    "synthetic attachment bytes, not a real document"
  );
  const hash = sha256(bytes);

  it("writes create-only under a computed SHA-256 filename and approved extension", async () => {
    const path = `attachments/${hash}.pdf`;
    const { transport, fetchMock } = authorized(writeResponse(bytes, path));
    await expect(transport.writeAttachment(bytes, "pdf")).resolves.toEqual({
      hash,
      sha: blobSha(bytes),
    });
    expect(fetchMock.mock.calls[2][0]).toBe(
      `${ORIGIN}${REPO}/contents/${path}`
    );
    const body = JSON.parse(fetchMock.mock.calls[2][1]!.body as string);
    expect(body).toMatchObject({
      branch: "main",
      content: Buffer.from(bytes).toString("base64"),
    });
    expect(body).not.toHaveProperty("sha");
  });

  it("supports extensionless hash names without accepting arbitrary paths", async () => {
    const path = `attachments/${hash}`;
    const { transport } = authorized(fileResponse(bytes, path));
    await expect(transport.readAttachment(hash)).resolves.toEqual({
      bytes,
      sha: blobSha(bytes),
    });
  });

  it("checks both Git blob SHA and content SHA-256 on reads", async () => {
    const path = `attachments/${hash}.png`;
    const { transport, fetchMock } = authorized(fileResponse(bytes, path));
    await expect(transport.readAttachment(hash, "png")).resolves.toEqual({
      bytes,
      sha: blobSha(bytes),
    });
    expect(fetchMock.mock.calls[2][0]).toBe(
      `${ORIGIN}${REPO}/contents/${path}?ref=main`
    );
    const wrongHash = "f".repeat(64);
    const bad = authorized(fileResponse(bytes, `attachments/${wrongHash}.png`));
    await expect(
      bad.transport.readAttachment(wrongHash, "png")
    ).rejects.toMatchObject({ code: "integrity" });
  });

  it("also supports bounded private raw binary reads", async () => {
    const large = new Uint8Array(1024 * 1024 + 1).fill(42);
    const largeHash = sha256(large);
    const path = `attachments/${largeHash}.jpg`;
    const { transport, fetchMock } = authorized(
      fileResponse(large, path, { encoding: "none", content: "" }),
      new Response(large)
    );
    await expect(transport.readAttachment(largeHash, "jpg")).resolves.toEqual({
      bytes: large,
      sha: blobSha(large),
    });
    expect(fetchMock.mock.calls[3][0]).toBe(
      `${ORIGIN}${REPO}/contents/${path}?ref=main`
    );
  });

  it.each([409, 422])(
    "does not replace an existing attachment on %i",
    async status => {
      const { transport, fetchMock } = authorized(
        jsonResponse({ message: "synthetic conflict" }, { status })
      );
      await expect(
        transport.writeAttachment(bytes, "pdf")
      ).rejects.toMatchObject({ code: "conflict" });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(
        JSON.parse(fetchMock.mock.calls[2][1]!.body as string)
      ).not.toHaveProperty("sha");
    }
  );

  it.each([
    "../ledger.json",
    "https://evil.invalid",
    "//evil.invalid",
    "a".repeat(64) + ".png",
    "A".repeat(64),
    "a".repeat(64) + "?token=x",
    "%2e%2e/",
    "a\\b",
  ])("rejects unsafe hash %s before any request", async invalid => {
    const { transport, fetchMock } = responses();
    await expect(transport.readAttachment(invalid)).rejects.toMatchObject({
      code: "invalid-argument",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    "../json",
    "svg",
    "html",
    "PNG",
    "png?token=x",
    ".jpg",
    "https://evil.invalid",
  ])(
    "rejects unaudited attachment extension %s before any request",
    async extension => {
      const { transport, fetchMock } = responses();
      await expect(
        transport.readAttachment(
          hash,
          extension as GithubVaultAttachmentExtension
        )
      ).rejects.toMatchObject({ code: "invalid-argument" });
      await expect(
        transport.writeAttachment(
          bytes,
          extension as GithubVaultAttachmentExtension
        )
      ).rejects.toMatchObject({ code: "invalid-argument" });
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it("snapshots caller-owned attachment bytes before asynchronous authorization", async () => {
    const mutable = new Uint8Array(bytes);
    const path = `attachments/${hash}.pdf`;
    const { transport, fetchMock } = authorized(writeResponse(bytes, path));
    const pending = transport.writeAttachment(mutable, "pdf");
    mutable.fill(0);
    await expect(pending).resolves.toHaveProperty("hash", hash);
    const body = JSON.parse(fetchMock.mock.calls[2][1]!.body as string);
    expect(Buffer.from(body.content, "base64")).toEqual(Buffer.from(bytes));
  });

  it("rejects oversized or invalid upload input before network calls", async () => {
    const { transport, fetchMock } = responses();
    await expect(
      transport.writeAttachment(
        new Uint8Array(GITHUB_VAULT_LIMITS.attachmentBytes + 1)
      )
    ).rejects.toMatchObject({ code: "too-large" });
    await expect(
      transport.writeAttachment("not bytes" as unknown as Uint8Array)
    ).rejects.toMatchObject({ code: "invalid-argument" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects oversized download metadata before raw data is fetched", async () => {
    const { transport, fetchMock } = authorized(
      fileResponse(bytes, `attachments/${hash}.pdf`, {
        size: GITHUB_VAULT_LIMITS.attachmentBytes + 1,
        encoding: "none",
        content: "",
      })
    );
    await expect(transport.readAttachment(hash, "pdf")).rejects.toMatchObject({
      code: "too-large",
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
