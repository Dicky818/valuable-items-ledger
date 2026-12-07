import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";

const PROJECT_ROOT = import.meta.dirname;

// A self-contained favicon: no public directory or hosted asset dependency.
const ICON = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0c332e"/><path d="M14 17h15a6 6 0 0 1 6 6v26a9 9 0 0 0-8-4H14V17Zm36 0H39a4 4 0 0 0-4 4v28a9 9 0 0 1 8-4h7V17Z" fill="#f4ead5"/><path d="M35 22v26" stroke="#0c332e" stroke-width="2"/></svg>'
)}`;

function pagesOutput(): Plugin {
  return {
    name: "isolated-pages-output",
    enforce: "post",
    configResolved(config) {
      if (config.mode !== "pages") throw new Error("Use --mode pages for the Pages preview.");
      // Absolute pathname bases allow one identical HTML document at every
      // emitted route. The CLI owns the repository name; no host is hardcoded.
      if (
        !config.base.startsWith("/") ||
        config.base.startsWith("//") ||
        !config.base.endsWith("/") ||
        /[?#]/.test(config.base)
      ) {
        throw new Error(
          "Pages --base must be a pathname such as / or /repository/."
        );
      }
    },
    transformIndexHtml: {
      // Remove template-only resources before Vite resolves assets/env tokens.
      order: "pre",
      handler(html) {
        const cleanHtml = html
          .replace(/<!--[^]*?-->/g, "")
          .replace(/<script\b[^]*?<\/script\s*>/gi, script =>
            /VITE_ANALYTICS_|data-website-id|\/umami\b|\/__manus__\//i.test(
              script
            )
              ? ""
              : script
          )
          .replace(/<link\b[^>]*>/gi, link =>
            /\brel\s*=\s*["'][^"']*\b(?:manifest|icon)\b[^"']*["']/i.test(link)
              ? ""
              : link
          );
        return {
          html: cleanHtml,
          tags: [
            {
              tag: "link",
              attrs: { rel: "icon", type: "image/svg+xml", href: ICON },
              injectTo: "head",
            },
          ],
        };
      },
    },
    load(id) {
      // Type-only shared API imports are erased normally. A real runtime
      // dependency on server code must never become part of this static app.
      const file = id.split("?", 1)[0];
      if (
        file.startsWith(`${path.resolve(PROJECT_ROOT, "server")}${path.sep}`)
      ) {
        throw new Error(`Pages cannot bundle a server runtime module: ${file}`);
      }
    },
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        const index = bundle["index.html"];
        if (!index || index.type !== "asset") {
          throw new Error(
            "Pages build did not emit the original client/index.html."
          );
        }
        // Keep the normal pathname-based Wouter routes. No hash-router shim,
        // redirect script, or service worker is needed for direct /recycle/.
        for (const fileName of ["recycle/index.html", "404.html"]) {
          this.emitFile({ type: "asset", fileName, source: index.source });
        }
        this.emitFile({ type: "asset", fileName: ".nojekyll", source: "" });
      },
    },
  };
}

// Build: pnpm exec vite build --mode pages --config vite.pages.config.ts --base /valuable-items-ledger/
// Root-hosted build: use the same command with --base /.
// Preview: pnpm exec vite preview --mode pages --config vite.pages.config.ts --base /valuable-items-ledger/
export default defineConfig({
  // This config is independent of vite.config.ts: no Manus runtime, debug
  // collector, location annotation, analytics, or backend build plugins.
  plugins: [react(), tailwindcss(), pagesOutput()],
  root: path.resolve(PROJECT_ROOT, "client"),
  publicDir: false,
  // Never load repository .env files or expose inherited VITE_* credentials.
  envDir: false,
  envPrefix: [],
  resolve: {
    dedupe: [
      "react",
      "react-dom",
      "@trpc/react-query",
      "@tanstack/react-query",
    ],
    alias: {
      react: path.resolve(PROJECT_ROOT, "node_modules/react"),
      "react-dom": path.resolve(PROJECT_ROOT, "node_modules/react-dom"),
      "react/jsx-runtime": path.resolve(
        PROJECT_ROOT,
        "node_modules/react/jsx-runtime.js"
      ),
      "react/jsx-dev-runtime": path.resolve(
        PROJECT_ROOT,
        "node_modules/react/jsx-dev-runtime.js"
      ),
      "@": path.resolve(PROJECT_ROOT, "client", "src"),
      "@shared": path.resolve(PROJECT_ROOT, "shared"),
      "@assets": path.resolve(PROJECT_ROOT, "attached_assets"),
    },
  },
  optimizeDeps: {
    exclude: ["@trpc/server", "@trpc/react-query", "@tanstack/react-query"],
  },
  build: {
    outDir: path.resolve(PROJECT_ROOT, "dist", "pages"),
    emptyOutDir: true,
    sourcemap: false,
  },
});
