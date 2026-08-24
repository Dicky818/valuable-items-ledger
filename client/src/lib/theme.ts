export type AppTheme = "light" | "dark";

export function resolveInitialTheme(storedTheme: string | null, prefersDark: boolean, defaultTheme: AppTheme): AppTheme {
  if (storedTheme === "light" || storedTheme === "dark") return storedTheme;
  return prefersDark ? "dark" : defaultTheme;
}

export function toggleAppTheme(theme: AppTheme): AppTheme {
  return theme === "light" ? "dark" : "light";
}
