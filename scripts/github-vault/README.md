# 私庫 JSON ledger vault v1

離線、provider-independent 的基礎格式與 Python 3 標準庫 CLI。**不會連線、讀取應用程式資料庫、匯出既有資料、建立 GitHub repo、commit、push 或部署**。本次測試全為合成資料。實際建庫、權限、匯出與回復仍需另行授權及實作。

## 空白初始化（專案根目錄執行）

```sh
python3 scripts/github-vault/vault.py init scripts/github-vault/blank-vault --owner-id 1
```

`1` 是明確指定的本地帳本擁有者 ID，**不是身份查詢或自動預設**；請由可信來源指定。僅建立不存在的新目錄及 `attachments/`、`ledger.json`，不覆蓋任何現有目錄。父目錄須已存在；拒絕符號連結路徑。Linux 目錄權限 `0700`、JSON `0600`，但這不是加密。成功輸出單行 JSON（包含新 `ledgerId`）；錯誤 JSON 寫 stderr、退出碼 `2`，成功為 `0`。檔案系統寫入失敗時可能留下新建的部分目錄，絕不刪除既有資料。

需要可重現的空白 JSON，可明確指定 UUID（僅示範，不代表既有帳本）：

```sh
python3 scripts/github-vault/vault.py init scripts/github-vault/blank-vault --owner-id 1 --ledger-id 11111111-1111-4111-8111-111111111111
```

最小帳本結構（全部空陣列、不猜測姓名／類別／貨幣／名目）：

```json
{
  "format": "valuable-items-ledger-vault",
  "version": 1,
  "ledgerId": "11111111-1111-4111-8111-111111111111",
  "ownerId": 1,
  "tables": {
    "users": [],
    "categories": [],
    "receiptDocuments": [],
    "receiptAnalysisHistory": [],
    "items": [],
    "exchangeRates": [],
    "itemPhotos": []
  }
}
```

## 明確範圍的驗證

```sh
# 只讀指定 ledger.json：結構、欄位型別、日期、關係、預期 owner/ledger、保守 URL/secret 規則
python3 scripts/github-vault/vault.py validate scripts/github-vault/blank-vault --owner-id 1 --ledger-id 11111111-1111-4111-8111-111111111111

# 額外明確授權：讀取本地附件、逐檔計算 SHA-256、拒絕缺件／變更／未引用附件／symlink
python3 scripts/github-vault/vault.py validate scripts/github-vault/blank-vault --owner-id 1 --ledger-id 11111111-1111-4111-8111-111111111111 --check-attachments

# 單元測試；暫存合成資料均建立於本目錄，結束即清除，不讀真實資料
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/github-vault -p 'test_*.py' -v
```

`--owner-id`、`--ledger-id` 都必填：必須從另行可信的設定取得，不能把待驗檔案自述身份當成可信來源。這是異主／異帳本拒絕，不是登入驗證、防偽簽章或惡意使用者認證。JSON 最大 16 MiB、拒絕重複鍵及 NaN/Infinity、巢狀深度有上限。

## 與 `drizzle/schema.ts` 的覆蓋

以目前七張資料表的 camelCase 名稱保存：`users`、`categories`、`receiptDocuments`、`receiptAnalysisHistory`、`items`、`exchangeRates`、`itemPhotos`。**完整欄位及型別的機器可執行契約是 `vault.py` 的 `SCHEMA`**；所有列欄位都須存在，允許 null 的欄位顯式存 null，不默默補值、刪欄或容忍未知欄位。

- 保留原 ID、業務使用者設定、類別／ownerKey／排序、商店、價格、日期、保固、狀態、備註、customFields、軟刪除、原時間、匯率的 provider 歷史標籤、收據分析來源／信心／evidence／lineItems，及照片／收據關係。空白初始化不合成 `users` 列。
- 安全例外：`users.openId`、`users.loginMethod` 是登入識別／方式，**不入库**；`items.imageUrl` 必須為 `null`，不得保留 provider/public URL；`items.imageKey`、`itemPhotos.imageKey`、`receiptDocuments.fileKey` 改為附件引用物件。匯出作者必須明確記錄此映射，不能把缺少檔案或無法安全轉換的資料假装完整。
- 金額為 `DECIMAL(12,2)` 字串（如 `"123.45"`）；匯率為 `DECIMAL(18,8)` 字串（如 `"32.12345678"`），避免 JSON float 損失／四捨五入。收據 `lineItems` 的 quantity/purchaseAmount 仍依 schema 為有限 JSON 數字／null。
- 日期 `YYYY-MM-DD`；timestamp 為 ISO `YYYY-MM-DDTHH:MM:SS[.ffffff][Z|±HH:MM]`，允許無時區但不猜時區。SQL 非法日期／時間不自動修補。
- 單一擁有者：非空業務列要求 `users.id == ownerId`；私人類別 `isSystem=0, userId=ownerId, ownerKey=ownerId`；共用系統類別 `isSystem=1, userId=null, ownerKey=0`。外鍵必須存在，包含軟刪除列；拒絕重複 row ID、類別 owner/name、匯率 pair/date。名稱唯一性採精確字串，**未模擬 MySQL collation**。

## 附件及不能過度承諾的安全範圍

推薦檔名 `attachments/<sha256>.<ext>`；引用只能是：

```json
{"path": "attachments/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg", "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}
```

上例雜湊是佔位符；實際必須對原始二進位 bytes 計算 SHA-256。接受 `jpg/jpeg/png/webp/gif/heic/heif/avif/tif/tiff/bmp/pdf`，路徑為 `attachments/` 下 POSIX 相對安全 ASCII 字段（可用子目錄）；拒絕絕對路徑、`..`、反斜線、percent encoding、隱藏檔、query/fragment、未知副檔名及 URL。同一路徑不得宣稱不同雜湊。

所有 JSON 字串（連同備註、證據、customFields 鍵值）保守拒絕帶 scheme 的 URL/URI、`//` 及已知 credential 欄位／模式（例如 token、password、private key、GitHub PAT）。可能有 false positive；若原業務文字含 URL／命中規則，**應報告阻擋並另行決定清理方式，不得悄悄遺失資料**。裸域名、刻意混淆／編碼、未知秘密等不保證偵測；也不能保證附件內沒有 secrets、EXIF 個資、惡意內容，或副檔名符合實際 MIME。標準結構驗證不讀附件、不保證其存在／正確；只有 `--check-attachments` 會讀取並驗 hash。此工具只驗指定 JSON 與可選的 `attachments/`，**不是整個 repository 的 secret scanner**，也不保證並行修改下無 TOCTOU；應在受控、靜止的工作目錄執行。

GitHub「private」必須由建庫操作另行確認；工具永遠回報 `repositoryPrivacyVerified: false`、驗證結果 `completeSecretDetection: false`。私庫仍可被有權限的協作者與整合讀取；SHA-256 是完整性比對，不是加密、權限檢查或簽章。不要把 `.env`、登入資料、API 金鑰、資料庫連線字串或其他非帳本檔案提交；如不慎提交，刪除當前檔案並不能移除 Git 歷史，需撤銷／輪替憑證及處理歷史。v1 不提供自動匯出、匯入／回復、增量同步、GitHub OAuth/PAT 管理或遠端驗證。
