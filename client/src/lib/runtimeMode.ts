// Pages is a backend-free, read-only build, not the normal production app.
export const isPagesPreview = import.meta.env.MODE === "pages";
export const pagesRouterBase = isPagesPreview
  ? import.meta.env.BASE_URL.replace(/\/+$/, "")
  : "";
