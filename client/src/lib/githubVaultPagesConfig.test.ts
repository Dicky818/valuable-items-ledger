import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { build, resolveConfig } from "vite";

const configFile = fileURLToPath(
  new URL("../../../vite.pages.config.ts", import.meta.url)
);
// Synthetic canaries only, not an exported private ledger or real owner ID.
const ledgerId = "9c2e4f81-7a6b-4d39-8e15-26f0b3a5d947";
const ownerId = "1928374650";
const bindingHash = createHash("sha256")
  .update(`ledger-binding-v1:${ledgerId}:${ownerId}`, "utf8")
  .digest("hex");

afterEach(() => vi.unstubAllEnvs());

describe("Pages public binding build boundary", () => {
  it("emits only the independently supplied fingerprint, never plaintext binding values or inherited env", async () => {
    vi.stubEnv("PAGES_GITHUB_CLIENT_ID", "Iv1.synthetic-canary");
    vi.stubEnv("PAGES_GITHUB_BROKER_ORIGIN", "https://broker.example.com");
    vi.stubEnv("PAGES_GITHUB_BINDING_HASH", bindingHash);
    vi.stubEnv("PAGES_GITHUB_LEDGER_ID", ledgerId);
    vi.stubEnv("PAGES_GITHUB_LEDGER_OWNER_ID", ownerId);
    vi.stubEnv("VITE_LEDGER_GH_LEDGER_ID", ledgerId);
    vi.stubEnv("VITE_LEDGER_GH_LEDGER_OWNER_ID", ownerId);
    vi.stubEnv("VITE_LEDGER_GH_BINDING_HASH", "f".repeat(64));
    vi.stubEnv("VITE_UNRELATED_SECRET", "SYNTHETIC_PRIVATE_ENV_CANARY");
    const inline = {
      configFile,
      mode: "pages",
      base: "/valuable-items-ledger/",
      logLevel: "silent" as const,
    };
    const config = await resolveConfig(inline, "build");
    expect(config.envDir).toBe(false);
    expect(config.envPrefix).toEqual([]);
    expect(config.define).toEqual({
      "import.meta.env.VITE_LEDGER_GH_CLIENT_ID": JSON.stringify(
        "Iv1.synthetic-canary"
      ),
      "import.meta.env.VITE_LEDGER_GH_BROKER_ORIGIN": JSON.stringify(
        "https://broker.example.com"
      ),
      "import.meta.env.VITE_LEDGER_GH_BINDING_HASH":
        JSON.stringify(bindingHash),
    });
    const result = await build({ ...inline, build: { write: false } });
    if ("on" in result) throw new Error("Unexpected watch build");
    const bundles = Array.isArray(result) ? result : [result];
    const files = bundles.flatMap(bundle => bundle.output);
    const emitted = files
      .map(file => (file.type === "chunk" ? file.code : String(file.source)))
      .join("\n");
    expect(emitted).toContain(bindingHash);
    expect(emitted).toContain("Iv1.synthetic-canary");
    expect(emitted).not.toContain(ledgerId);
    expect(emitted).not.toContain(ownerId);
    expect(emitted).not.toContain("ledger-binding-v1:" + ledgerId);
    expect(emitted).not.toContain("SYNTHETIC_PRIVATE_ENV_CANARY");
    expect(emitted).not.toContain("f".repeat(64));
    expect(emitted).not.toContain("VITE_LEDGER_GH_LEDGER_ID");
    expect(emitted).not.toContain("VITE_LEDGER_GH_LEDGER_OWNER_ID");
    expect(files.some(file => file.fileName.endsWith(".map"))).toBe(false);
  }, 30000);
});
