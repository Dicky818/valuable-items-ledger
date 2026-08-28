import { RefreshCw, X } from "lucide-react";
import { useEffect, useState } from "react";

export default function UpdateNotice() {
  const [waitingWorker, setWaitingWorker] = useState<ServiceWorker | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    let registration: ServiceWorkerRegistration | undefined;
    let installing: ServiceWorker | null = null;

    const listenForWaitingWorker = () => {
      if (registration?.waiting && navigator.serviceWorker.controller) {
        setWaitingWorker(registration.waiting);
      }
    };
    const onUpdateFound = () => {
      installing = registration?.installing ?? null;
      installing?.addEventListener("statechange", () => {
        if (installing?.state === "installed") listenForWaitingWorker();
      });
    };

    void navigator.serviceWorker.getRegistration().then(found => {
      registration = found;
      if (!registration) return;
      listenForWaitingWorker();
      registration.addEventListener("updatefound", onUpdateFound);
      void registration.update().catch(() => undefined);
    });

    return () => registration?.removeEventListener("updatefound", onUpdateFound);
  }, []);

  if (!waitingWorker || dismissed) return null;
  return (
    <aside className="fixed bottom-4 left-4 right-4 z-50 mx-auto flex max-w-lg items-center gap-3 rounded-2xl border border-emerald-200 bg-card p-3 shadow-xl dark:border-emerald-800" role="status" aria-live="polite">
      <RefreshCw className="h-4 w-4 shrink-0 text-[#166458] dark:text-emerald-300" />
      <p className="min-w-0 flex-1 text-xs leading-5 text-foreground">新版帳本已就緒，重新載入即可使用收據拍攝與自動預填功能。</p>
      <button type="button" className="rounded-lg bg-[#166458] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#104c43]" onClick={() => { waitingWorker.postMessage({ type: "SKIP_WAITING" }); window.setTimeout(() => window.location.reload(), 120); }}>立即更新</button>
      <button type="button" className="rounded-lg p-1 text-muted-foreground hover:bg-muted" onClick={() => setDismissed(true)} aria-label="暫時關閉新版更新提示"><X className="h-4 w-4" /></button>
    </aside>
  );
}
