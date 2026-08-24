import DashboardLayout from "@/components/DashboardLayout";
import { lazy, Suspense } from "react";

const Ledger = lazy(() => import("./Ledger"));

export default function Home() {
  return <DashboardLayout><Suspense fallback={null}><Ledger /></Suspense></DashboardLayout>;
}
