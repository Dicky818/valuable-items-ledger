# 珍藏帳本

珍藏帳本是一個以手機操作為先的個人物品帳本（PWA）。拍下一張收據，核對商家、日期與金額，再選擇要記錄的物品。日後可按分類查看資產估值、查找購買憑證，或列印一份供保險用途參考的資產報表。

**[開啟珍藏帳本](https://valuledger-kuz9qdov.manus.space) · [版本歷程](./CHANGELOG.md) · [最新改版驗收](./docs/mobile-entry-ux-acceptance.md)**

## 記錄第一件物品

1. 登入後打開「新增物品」，選擇「拍收據」、「拍物品」，或直接輸入名稱及購買資料。
2. 拍收據後，辨識結果只會**預填**，不會自動入帳。按「前往核對」可跳到辨識不確定的欄位。同一張收據有多項商品時，可只勾選需要的項目，對照小計後再確認建立。
3. 如要保存原始收據，須明確勾選私密憑證；只想保留文字辨識歷程，可在分析前單獨選擇。物品照片與私密收據可以一併保存。

## 帳本還可以做甚麼？

| 需要 | 做法 |
| --- | --- |
| 查看資產與保固 | 用基準幣別查看跨幣別估值及分類分布，按保固狀態篩選物品。 |
| 整理或分享清單 | 從「資料工具」匯入或匯出 CSV，或開啟保險資產報表，透過瀏覽器列印並另存 PDF。 |
| 找回誤刪物品 | 移至回收桶後立即按「復原」，只會還原剛才刪除的那一批；稍後亦可在回收桶還原。 |
| 離線記錄 | 登入帳戶的待同步項目會保存在該裝置，連線後再同步。收據影像辨識需要網絡，離線時可改用手填。 |

**舊版更新提示：** 如舊版仍有待同步物品，請先用原帳戶連線完成同步再更新。新版不會把無法確認擁有者的舊本機資料自動歸入目前帳戶。

## 本機開發

專案使用 React、TypeScript、Vite、tRPC、Drizzle ORM、MySQL 相容資料庫及 Dexie（IndexedDB）。開發環境使用 Node.js 22 與 pnpm 10.4.1。

```sh
git clone https://github.com/Dicky818/valuable-items-ledger.git
cd valuable-items-ledger
pnpm install --frozen-lockfile
```

如要執行完整服務，請使用獨立的開發資料庫並設定 `DATABASE_URL`；登入需要 `JWT_SECRET`、`VITE_APP_ID`、`OAUTH_SERVER_URL` 和 `VITE_OAUTH_PORTAL_URL`；影像辨識及檔案儲存使用 `BUILT_IN_FORGE_API_URL` 和 `BUILT_IN_FORGE_API_KEY`。請透過部署環境或未納入 Git 的本機 `.env` 提供設定，不要提交金鑰、連線字串或真實收據。

```sh
pnpm exec drizzle-kit migrate  # 只對上述開發資料庫套用已提交的遷移
pnpm dev                      # 預設 http://localhost:3000；以終端顯示的埠號為準
```

```sh
pnpm check   # TypeScript 型別檢查
pnpm test    # Vitest 測試
pnpm build   # 建置前端及伺服器
```

## GitHub Pages：手動發布前端

公開首頁是無資料的介面預覽。私人帳本另存在 GitHub 私人儲存庫，**不在 Pages 網站或本公開庫中**。未設定登入、或尚未核實和匯入原有帳本時，不能從 Pages 讀到原有物品。不要把密碼、個人權杖、收據、匯出檔或資料庫連線字串加入此庫。詳見[私人 JSON 帳本的設定與遷移](./docs/github-private-json.md)。

1. 到 **Settings → Pages → Build and deployment**，確認 Source 是 **GitHub Actions**。
2. 打開 [Deploy frontend to GitHub Pages](https://github.com/Dicky818/valuable-items-ledger/actions/workflows/deploy-pages.yml)，按 **Run workflow**，選 `main`。保留 **Publish after checks pass** 勾選才會發布；取消勾選只會建置及驗證。
3. 等 `build` 和 `deploy` 都變綠，再從 `github-pages` 部署結果開啟網站。此庫預設網址是 `https://dicky818.github.io/valuable-items-ledger/`。推送提交不會自動發布。

工作流程只上載 `dist/pages/`；不要改為上載儲存庫根目錄或完整後端建置輸出。可在本機用相同指令檢查：

```sh
pnpm exec vite build --mode pages --config vite.pages.config.ts --base /valuable-items-ledger/
python3 scripts/check-pages-artifact.py dist/pages /valuable-items-ledger/
```

## 版本與文件

[版本歷程](./CHANGELOG.md)按日期整理重要改動及回退，並連到相應的 Git 提交。最近一次功能改版是 **2026-12-07**：手機首屏新增、收據逐項核對、批次刪除後復原，以及共用裝置的帳戶隔離。該版本通過 51 項測試；iPhone Safari 的相機返回與軟鍵盤遮擋仍待真機驗證。

- [手機改版驗收與已知限制](./docs/mobile-entry-ux-acceptance.md)
- [收據明細拆分與私密憑證設計](./docs/receipt-itemization-design.md)
- [匯率換算與保固提醒設計](./docs/fx-and-warranty-design.md)
