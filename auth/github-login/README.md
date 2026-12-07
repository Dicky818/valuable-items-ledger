# GitHub App 登入交換器（獨立模組）

只處理 GitHub App web OAuth authorization code + S256 PKCE。`worker.mjs` 提供標準 `export default { fetch(request, env) }`；不讀寫帳本、不存 session、不提供 refresh／proxy API。這次只有本機實作與 mock 測試，**沒有部署、設定真實金鑰、呼叫外部服務或查詢私人資料**。

## 託管與最小權限

須由你**獨立部署** HTTPS 交換器；Cloudflare Worker 只是可選託管，不強綁 Cloudflare，也不需 AWS／Manus。其他支援 Web Fetch API 的主機可呼叫同一 handler，並注入 `GITHUB_CLIENT_ID` 與秘密 `GITHUB_CLIENT_SECRET`。`wrangler.toml.example` 沒有真 secret，且預設關閉 workers.dev／preview／observability；使用 Cloudflare 時自行複製設定、配置路由並以主機秘密管理器注入 secret。不要把 secret 放進 Pages、Git、設定範本或建置產物；主機、反向代理與 APM 也須停用請求／回應內容及 Authorization 記錄與快取。

GitHub App callback **固定**為 `https://dicky818.github.io/valuable-items-ledger/auth/`；啟用短效 user access token，不選「退出 token expiration」。本模組僅需自動附帶的 **Metadata: Read-only**，不設 OAuth `scope`，其他 repository／account／organization permissions 全為 No access、無 webhook。只安裝到目標私有 repo。交換器本身不動資料；本專案的帳本編輯介面另需同一 App 在指定私庫上的 Contents: Read and write，不要授權任何其他庫。

## Pages 接駁

Pages 已提供獨立的 /private/ 入口及 /auth/ 回呼。以下是接駁其他前端的獨立範例，本專案使用對應 TypeScript 實作。真實登入仍需設定、部署此交換器並填入建置變數；公開 client ID 必須與交換器相同：

```js
import { createGitHubLogin } from './auth/github-login/frontend.mjs';
const login = createGitHubLogin({
  clientId: 'YOUR_PUBLIC_APP_CLIENT_ID',
  workerOrigin: 'https://YOUR-INDEPENDENT-HOST', // 僅 origin，不含 /exchange
});
// 按鈕：await login.beginLogin(); // 同分頁導向 github.com 登入
// 固定 callback：await login.finishLogin(); // 原地接回 SPA
// 使用時：login.getAccessToken(); // 不放 DOM、URL、store 或任何持久儲存
// 登出：login.logout(); // 本機丟棄；不等同 GitHub 撤銷授權
```

只有單次 state＋PKCE verifier／建立時間暫存 `sessionStorage`（十分鐘 TTL）；callback 在交換前刪除它並清除 URL。`POST /exchange` 的 JSON 僅 `{code,code_verifier}`，瀏覽器自動送 Origin，不帶 cookie。token 只在 closure 記憶體，到期／登出清除，重整即失去；refresh token 完全丟棄。前端 token 消費端也不得記錄或持久化；callback 務必避開 service-worker／CDN 快取與第三方腳本、遙測，套用 `Referrer-Policy: no-referrer`。

## 安全邊界與離線驗證

只允許確切 Origin `https://dicky818.github.io`；OPTIONS 僅 POST＋Content-Type，無 wildcard／credentials。**路徑不能隔離同來源相鄰 repo；CORS 不是驗證，也擋不住偽造 Origin 的非瀏覽器客戶端。** 同來源惡意腳本／XSS 可碰 sessionStorage 和記憶體；需要隔離就應搬至獨立 origin（必須另行變更固定政策）。

交換固定 `https://github.com/login/oauth/access_token` 和 callback，所有上游不跟隨轉址。機密／token 只送 GitHub 固定端點；唯一例外是驗證通過後把 access token 回給前端。先拒絕非 `ghu_`／非 Bearer／缺少有效 expiry／超過八小時 token，再用 GitHub `/user` 驗證 numeric ID **285134635**，以 `/repositories/1487713996` 驗證 ID、owner numeric ID 與 `dicky818` matched、`private === true`、`has_pages === false`，才回 `{access_token,token_type,expires_in}`。回應一律 no-store，錯誤不洩漏上游內容，無 token／secret logs；上游檢查僅 metadata，不讀私有帳本內容。

```sh
node --test auth/github-login/*.test.mjs
```

Node 22+、零依賴，所有 GitHub／交換回應均為合成 mock。測試通過不代表 GitHub App 設定、真實 OAuth 或部署已驗證；正式啟用前須由你完成上述託管、設定及線上驗收。
