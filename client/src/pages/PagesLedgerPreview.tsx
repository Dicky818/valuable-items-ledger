import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ArchiveRestore, Search, LockKeyhole } from "lucide-react";
import { Link } from "wouter";
import {
  AssetInsights,
  ConvertedTotalCard,
  EmptyState,
  LedgerHeader,
  TotalCard,
} from "./Ledger";

// No owner, sample records, local queue, auth hooks, or API hooks are mounted.
export default function PagesLedgerPreview({
  mode = "active",
}: {
  mode?: "active" | "recycle";
}) {
  return (
    <div className="mx-auto max-w-7xl space-y-5 pb-8">
      <LedgerHeader mode={mode} readOnly />
      <section
        role="status"
        className="flex items-start gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-900 dark:text-amber-200"
      >
        <div>
          <h2 className="font-semibold">GitHub Pages 唯讀訪客預覽</h2>
          <p className="mt-1 leading-6">
            此版本未連接後端，不會載入您的帳戶或物品資料；登入、新增、編輯、匯入、收據辨識與同步功能均未開放。
            私密 GitHub
            帳本使用下方獨立的選用授權入口，不會在訪客預覽中載入資料。
            {mode === "recycle" && "回收桶僅供介面預覽，無法刪除或還原物品。"}
          </p>
          <Button asChild variant="outline" size="sm" className="mt-3 min-h-10">
            <Link href="/private/">
              <LockKeyhole aria-hidden="true" className="mr-2 h-4 w-4" />
              開啟私密 GitHub 帳本
            </Link>
          </Button>
        </div>
      </section>

      {mode === "active" ? (
        <>
          <section
            className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3"
            aria-label="資產摘要"
          >
            <TotalCard
              eyebrow="目前持有"
              label="仍在身邊的資產"
              totals={[]}
              fallback="唯讀預覽，未載入資產資料"
              tone="emerald"
            />
            <TotalCard
              eyebrow="歷史累積"
              label="所有未刪除的購入紀錄"
              totals={[]}
              fallback="唯讀預覽，未載入購入紀錄"
              tone="sand"
            />
            <ConvertedTotalCard dashboard={undefined} readOnly />
          </section>
          <AssetInsights dashboard={undefined} readOnly />
        </>
      ) : (
        <section className="rounded-2xl border border-dashed bg-muted/30 px-5 py-4 text-sm text-muted-foreground">
          <ArchiveRestore className="mr-2 inline h-4 w-4" />
          回收桶中的物品不會計入資產總額。唯讀預覽未載入已刪除的物品。
        </section>
      )}

      <section
        className="rounded-[1.5rem] border bg-card p-3 shadow-[0_14px_35px_-26px_rgba(20,63,56,0.35)] sm:p-4"
        aria-label="唯讀搜尋與篩選"
      >
        <div className="flex flex-col gap-3 lg:flex-row">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              disabled
              placeholder="搜尋名稱或備註"
              aria-label="搜尋名稱或備註（唯讀預覽未開放）"
              className="h-11 rounded-xl border-0 bg-muted/70 pl-10"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button disabled variant="outline" className="h-11 rounded-xl">
              購買日期：新到舊
            </Button>
            <Button disabled variant="outline" className="h-11 rounded-xl">
              篩選
            </Button>
          </div>
        </div>
      </section>
      <section className="overflow-hidden rounded-[1.5rem] border bg-card shadow-[0_14px_35px_-26px_rgba(20,63,56,0.3)]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 sm:px-5">
          <div>
            <h2 className="font-semibold">
              {mode === "recycle" ? "已刪除的物品" : "物品清單"}
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              唯讀預覽 · 未載入資料
            </p>
          </div>
          {mode === "active" && (
            <Button disabled variant="outline" size="sm" className="min-h-10">
              資料工具
            </Button>
          )}
        </div>
        <EmptyState mode={mode} readOnly />
      </section>
    </div>
  );
}
