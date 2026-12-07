import DashboardLayout from "@/components/DashboardLayout";
import { isPagesPreview } from "@/lib/runtimeMode";
import { lazy, Suspense } from "react";

const Ledger = lazy(() => isPagesPreview ? import("./PagesLedgerPreview") : import("./Ledger"));

export default function Home() {
  return <DashboardLayout><Suspense fallback={null}><Ledger /></Suspense></DashboardLayout>;
}
