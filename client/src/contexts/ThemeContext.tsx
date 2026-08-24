import React, { createContext, useContext, useEffect, useState } from "react";

import { resolveInitialTheme, toggleAppTheme, type AppTheme } from "@/lib/theme";

type Theme = AppTheme;
const STORAGE_KEY = "cherish-ledger-theme";

interface ThemeContextType {
  theme: Theme;
  toggleTheme?: () => void;
  switchable: boolean;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

interface ThemeProviderProps {
  children: React.ReactNode;
  defaultTheme?: Theme;
  switchable?: boolean;
}

export function ThemeProvider({
  children,
  defaultTheme = "light",
  switchable = false,
}: ThemeProviderProps) {
  const [theme, setTheme] = useState<Theme>(() => {
    if (!switchable) return defaultTheme;
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      return resolveInitialTheme(stored, window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false, defaultTheme);
    } catch {
      // Storage may be blocked; the explicit default remains safe.
    }
    return defaultTheme;
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "dark") {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }

    if (!switchable) return;
    try { localStorage.setItem(STORAGE_KEY, theme); } catch { /* Storage is optional. */ }
  }, [theme, switchable]);

  useEffect(() => {
    if (!switchable) return;
    const syncTheme = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY && (event.newValue === "light" || event.newValue === "dark")) setTheme(event.newValue);
    };
    window.addEventListener("storage", syncTheme);
    return () => window.removeEventListener("storage", syncTheme);
  }, [switchable]);

  const toggleTheme = switchable
    ? () => {
        setTheme(toggleAppTheme);
      }
    : undefined;

  return (
    <ThemeContext.Provider value={{ theme, toggleTheme, switchable }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error("useTheme must be used within ThemeProvider");
  }
  return context;
}
