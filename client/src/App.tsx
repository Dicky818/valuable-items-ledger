import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/NotFound";
import { Route, Router as WouterRouter, Switch } from "wouter";
import { lazy, Suspense } from "react";
import ErrorBoundary from "./components/ErrorBoundary";
import DashboardLayout from "./components/DashboardLayout";
import UpdateNotice from "./components/UpdateNotice";
import { ThemeProvider } from "./contexts/ThemeContext";
import Home from "./pages/Home";
import { isPagesPreview, pagesRouterBase } from "./lib/runtimeMode";
import { captureGithubVaultCallback } from "./lib/githubVaultOAuth";

if (isPagesPreview) captureGithubVaultCallback();
const Ledger = lazy(() =>
  isPagesPreview
    ? import("./pages/PagesLedgerPreview")
    : import("./pages/Ledger")
);
const GitHubVault = lazy(() => import("./pages/GitHubVault"));
const GitHubVaultCallback = lazy(() => import("./pages/GitHubVaultCallback"));

function RecycleBin() {
  return (
    <DashboardLayout>
      <Suspense fallback={null}>
        <Ledger mode="recycle" />
      </Suspense>
    </DashboardLayout>
  );
}

function Router() {
  // make sure to consider if you need authentication for certain routes
  return (
    <Switch>
      <Route path={"/"} component={Home} />
      <Route path={"/recycle"} component={RecycleBin} />
      {isPagesPreview && (
        <Route path={"/private"}>
          <Suspense fallback={<p role="status">正在開啟私密入口…</p>}>
            <GitHubVault />
          </Suspense>
        </Route>
      )}
      {isPagesPreview && (
        <Route path={"/auth"}>
          <Suspense fallback={<p role="status">正在檢查授權回呼…</p>}>
            <GitHubVaultCallback />
          </Suspense>
        </Route>
      )}
      <Route path={"/404"} component={NotFound} />
      {/* Final fallback route */}
      <Route component={NotFound} />
    </Switch>
  );
}

// NOTE: About Theme
// - First choose a default theme according to your design style (dark or light bg), than change color palette in index.css
//   to keep consistent foreground/background color across components
// - If you want to make theme switchable, pass `switchable` ThemeProvider and use `useTheme` hook

function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider defaultTheme="light" switchable>
        <TooltipProvider>
          <Toaster />
          <WouterRouter base={pagesRouterBase}>
            <Router />
          </WouterRouter>
          {!isPagesPreview && <UpdateNotice />}
        </TooltipProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;
