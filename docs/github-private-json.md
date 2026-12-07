# 珍藏帳本：將私人資料存入 GitHub JSON

**公開程式庫與私人資料庫是兩個獨立的儲存庫。** Pages 只發布介面。[私人資料庫](https://github.com/Dicky818/valuable-items-ledger-data)不啟用 Pages，只有獲准的帳戶能開啟。不要把資料加在公開庫的另一個分支，也不要放在 `client/public/`、GitHub Actions 的日誌、產物或快取。登入 Pages 前看不到自己的原有物品，不等於資料已被刪除。

## 第一次搬資料

1. 在原正式版登入並完成各裝置尚未同步的更改。確認正式站帳戶編號（不是 GitHub 使用者編號）。不要提供密碼、Cookie、整段身份回應或連線字串。
2. 在經確認連接**正式資料庫**的受信環境執行 `scripts/export-owner-vault.ts`，先預檢。核對物品及回收桶的數量，再匯出到公開專案目錄以外的私有暫存目錄。原帳本只讀，不按名字、電郵或第一筆使用者猜測擁有人。CSV 不是完整來源：可能欠缺共享收據、照片和辨識歷程。
3. 使用 [`vault.py`](../scripts/github-vault/) 按已知帳戶編號及匯出 UUID 驗證 `ledger.json`，再加 `--check-attachments` 核對附件的 SHA-256。照片與收據是私人庫 `attachments/` 中的原檔，不是公開圖片網址。檔案或附件如不能完整驗證，停止匯入，不以空白代替。
4. 確認接受 Git 保留歷史版本，然後執行首次匯入工具。它先核對 GitHub 帳戶、倉庫固定 ID、private 狀態、協作者、待接受邀請及指定的初始版本。所有資料及附件以**同一次普通提交**加入私人庫：不強制推送、不覆寫後續更改。下面指令以 `$DIR`、`$OWNER_ID`、`$LEDGER_ID` 為已確認的三個值；執行者須已使用 `gh` 登入有權限的帳戶，並已安裝 Git 和 Python 3.11 或以上。

   ```sh
   # 先驗證，不傳送帳本內容
   python3 scripts/github-vault/publish-initial.py "$DIR" --owner-id "$OWNER_ID" --ledger-id "$LEDGER_ID"
   # 核准正式移轉後才執行
   python3 scripts/github-vault/publish-initial.py "$DIR" --owner-id "$OWNER_ID" --ledger-id "$LEDGER_ID" --confirm-target Dicky818/valuable-items-ledger-data
   ```

5. 在只有本人可以看見的環境核對物品數量、幣別金額、回收桶、照片、收據及拆分物品的連結。新舊系統不會自動雙向同步；最終切換只用一邊寫入，避免遺漏。驗收前保留舊站，毋須停用服務或毀掉來源。

## 讓 GitHub Pages 登入自己的私人庫

**私人檔案只透過 GitHub API 讀寫，網頁不收集 GitHub 密碼或個人權杖。** 私人庫在 GitHub 網站上本來就需要授權；這不表示 GitHub Pages 應用程式自動取得同一身份。需要設定：

- 在帳戶中建立 GitHub App，選擇只有本人可安裝、只安裝到 `valuable-items-ledger-data`，儲存庫權限 `Contents: Read and write`（加上必要的唯讀 Metadata），不要給管理、Actions 或其他庫權限。設定 Web 回呼為 `https://dicky818.github.io/valuable-items-ledger/auth/`，並啟用到期的使用者權杖。
- 參考 [登入轉接器](../auth/github-login/) 設定獨立 HTTPS 服務。它只替瀏覽器完成授權碼交換，不儲存帳本。GitHub App 的 Client Secret 只放在該服務的機密設定中，不放到公開網站或版本控制。倉庫不要求使用 Manus、AWS 或其他資料庫；登入轉接器仍要有可執行伺服器端程式碼的地方。不要為了省去這一步在前端內建 PAT。
- 在**公開程式庫**的 Settings → Secrets and variables → Actions → **Variables** 建立 `PAGES_GITHUB_CLIENT_ID` 、`PAGES_GITHUB_BROKER_ORIGIN`（只含 HTTPS 來源，不含路徑）及 `PAGES_GITHUB_BINDING_HASH`。最後一項是 `ledger-binding-v1:<小寫帳本 UUID>:<原帳戶數字 ID>` 的 UTF-8 SHA-256 小寫十六進位，應在核對正式匯出後私下計算。只放摘要，不發布 UUID、原帳戶 ID 或任何憑證。先手動建置及測試，再手動發布。請不要把 Client Secret 或私庫內容填入上述公開變數。
- 設定後，唯讀預覽與私人入口是不同的畫面。授權碼與驗證資料只用一次；使用者權杖只保留在記憶體。輸出檔不應含帳本、附件或資料庫金鑰。資料變更以讀取時的檔案版本寫回；遇到另一部裝置已更新，重新載入和核對，不強制覆蓋。

## 私隱與功能邊界

- Git 歷史記錄會保留先前版本，包括已從最新版刪除的收據；**不同意這種保留方式，就不要將敏感附件匯入 Git**。授權帳戶和你安裝的 GitHub Apps 也可能具備存取權。不要加協作者、啟用 Pages、開啟自動公開鏡像或把資料庫改為公開。建議 GitHub 帳戶啟用兩步驗證。
- 同一 `dicky818.github.io` 下的其他專案與本 App 共用瀏覽器來源；只在這個來源發佈你信任的程式，不將私密帳本做成共用離線快取。這不是端對端加密方案。
- 已實作私人帳本的列表、基本欄位新增與編輯、回收及還原。完整附件閱覽、文件匯入匯出、移動裝置離線同步及新收據辨識仍未在新介面接妥；不等於舊站所有功能已上線。
- JSON 是資料儲存格式，不是影像辨識服務。保存既有辨識紀錄不代表新收據會自動辨識。辨識、完整功能及跨裝置使用必須逐項驗收；換服務處理收據影像前應先認可用途及私隱條件。

技術依據：[GitHub App 使用者登入與權杖交換](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app) · [GitHub 私人檔案讀寫與 SHA 更新](https://docs.github.com/en/rest/repos/contents)。
