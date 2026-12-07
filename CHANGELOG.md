# 版本歷程

[返回專案說明](Readme.md)

以下按日期由近至遠列出主要改動。提交連結可用來查看當時修改的程式碼；這些日期是開發紀錄，不等同正式上線日期。

## 2026-12-08

- **GitHub 私人 JSON 儲存**：區分公開介面與不設 Pages 的私人資料庫；加入擁有人驗證、JSON／附件驗證及首次匯入保護。登入還需 GitHub App 及獨立轉接器配置；程式提交不等於資料已遷移。參見[設定與切換說明](./docs/github-private-json.md)。

## 2026-12-07

- **文件**：新增[專案首頁說明](./Readme.md)及本版本歷程；未改動應用程式。
- **手機入口、收據核對及雙附件**（[8f120f2](https://github.com/Dicky818/valuable-items-ledger/commit/8f120f2e63a48da859c62cce443201ae264f3180)）：新增表單首屏提供「拍收據／拍物品」及直接手填；每張收據有獨立辨識狀態與重試，避免舊結果覆蓋新收據。低信心欄位可直接定位核對；拆分時可更正共用商家、幣別及日期，核對收據總額與已選合計。支援物品照片與明確選擇保存的私密收據；拆分照片只附於第一件已選物品。
- **手機首頁及批次復原**（[8f120f2](https://github.com/Dicky818/valuable-items-ledger/commit/8f120f2e63a48da859c62cce443201ae264f3180)）：首頁優先顯示估值、搜尋及清單；單件或批次移至回收桶後，可即時只復原伺服器回傳的本次實際移動項目，不影響原先已在回收桶的物品。
- **帳戶隔離**（[8f120f2](https://github.com/Dicky818/valuable-items-ledger/commit/8f120f2e63a48da859c62cce443201ae264f3180)）：記憶體查詢快取、本機清單快取與離線待同步佇列按登入帳戶分開；伺服器拒絕擁有者不符的同步。Service Worker 不快取 API 或私密影像。舊版未標示擁有者的佇列保留原樣，不自動歸入目前帳戶；有重要待同步紀錄者應先在原帳戶連線完成同步再更新。

## 2026-08-28

- **iPhone／Safari 圖片相容性**（[4a18fc2](https://github.com/Dicky818/valuable-items-ledger/commit/4a18fc29b83d964a85988beff2ebc11e0559ec89)）：完善 HEIC／HEIF 來源的影像元素解碼回退，修正 Safari canvas 實際輸出 PNG、卻標示為 WebP 而阻斷上傳的問題，改善照片及收據預填流程。
- **收據歷程、重新分析及逐欄核對**（[1fdb5fc](https://github.com/Dicky818/valuable-items-ledger/commit/1fdb5fc056354c6bf206ee255ecc681a7ecaf9b0)）：完成明確選擇保存的收據文字辨識歷程、私密憑證重新分析、自訂欄位及低信心逐欄提示；修正單件及批次建立時空白保固日期的相容性。
- **收據預填可靠性**（[ed1ed07](https://github.com/Dicky818/valuable-items-ledger/commit/ed1ed07b81a79c06d6a1c77a70602afc524c4c7b)）：經結構化輸出、備援模型及格式錯誤安全重試的多輪修正，完成商家、總額、幣別、日期預填及明細拆分預覽的端到端驗證，保留可編輯表單及手填回退。
- **PWA 更新提示**（[2262e36](https://github.com/Dicky818/valuable-items-ledger/commit/2262e36ab8a6796b108044bf76701e9c61d608c5)）：在修正舊應用程式殼層快取問題後，加入使用者可見的更新提示及 Service Worker 立即啟用支援，方便重新載入最新收據入口。

## 2026-08-27

- **收據預填流程修正**（[e173bbc](https://github.com/Dicky818/valuable-items-ledger/commit/e173bbc4188efbdfcfef69d4940fd8badc008c79)）：辨識完成後不再自動關閉表單，保留已預填資料，並提供明確的明細拆分入口。
- **多明細及私密憑證**（[d99c8bd](https://github.com/Dicky818/valuable-items-ledger/commit/d99c8bdfdb3df739158912014e9ad7746316babb)）：新增收據多明細辨識、逐項確認後批次建立，以及選擇性保存與受保護管理的私密憑證。

## 2026-08-26

- **收據拍攝與預填**（[360d4ad](https://github.com/Dicky818/valuable-items-ledger/commit/360d4ad86559c1c1a837f33f1b477f8d36614f0e)）：擷取商家、購買金額、幣別及日期，支援手動覆寫與失敗回退，保存商家欄位並修復預覽快取。

## 2026-08-25

- **物品照片輔助填寫**（[b458f8c](https://github.com/Dicky818/valuable-items-ledger/commit/b458f8c7b8734d20027ef9b7fba345f8196b194c)）：拍照後安全分析及預填表單，仍由使用者手動確認，並涵蓋失敗、低信心及覆寫後送出的整合測試。
- **回退多照片／深色模式增強版本**（[b141589](https://github.com/Dicky818/valuable-items-ledger/commit/b1415898269fe34f8ad1ede18a29cd5e78842ea8)）：回退至 `762bfbdb`，兩者檔案樹一致。前一天 `4b06512` 的物品詳情頁、最多八張照片輪播及深色模式增強已撤回，不應列作目前功能。

## 2026-08-24

- **曾加入、其後回退的多照片／深色版本**（[4b06512](https://github.com/Dicky818/valuable-items-ledger/commit/4b06512effe72f0a2c3b4fa74b11da3273195b23)）：曾新增受保護物品詳情頁、最多八張私有照片、滑動／方向鍵輪播及深色模式偏好保存與跨分頁同步；**已於 2026-08-25 回退，僅保留為歷史里程碑**。
- **保固、匯率及保險報表**（[762bfbd](https://github.com/Dicky818/valuable-items-ledger/commit/762bfbdbd984f6af171186f78f7de2208889c4f6)）：新增保固到期提醒與篩選、Frankfurter 匯率快取及基準幣別、分類資產圓餅圖，以及可另存為 PDF 的保險資產報表。
- **貴重物品帳本核心 PWA**（[d1a9b8b](https://github.com/Dicky818/valuable-items-ledger/commit/d1a9b8b5ca6256c3c338beeec7b25673d6b5d41c)）：建立多使用者隔離、安全照片、資產總覽、篩選、批次操作、回收桶、CSV 匯入／匯出、離線佇列及 PWA，並加入審閱與驗收文件。
- **專案起步**（[16eb5e6](https://github.com/Dicky818/valuable-items-ledger/commit/16eb5e6c3b56bb6b570c4f62cf506cd4ca409c34)）：建立初始專案骨架。
