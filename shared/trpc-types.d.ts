/**
 * Client-only router contract.  Keeping this as a declaration file prevents
 * Vite's browser dependency graph from traversing server router modules.
 */
export type AppRouter = import("../server/routers").AppRouter;
