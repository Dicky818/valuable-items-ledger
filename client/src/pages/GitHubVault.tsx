import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LockKeyhole, LogOut, ArchiveRestore } from "lucide-react";
import {
  clearGithubVaultSession,
  getGithubVaultAccessToken,
  githubVaultConfig,
  GITHUB_VAULT_REPOSITORY_URL,
  isTrustedGithubPagesLocation,
  onGithubVaultSessionCleared,
  startGithubVaultLogin,
} from "@/lib/githubVaultOAuth";
import {
  createGithubVaultTransport,
  GithubVaultError,
  type GithubVaultTransport,
} from "@/lib/githubVaultTransport";
import {
  changeGithubVaultItem,
  verifyGithubVaultBinding,
  GithubVaultSchemaError,
  type GithubVaultDocument,
  type GithubVaultItem,
  type GithubVaultItemDraft,
  type VerifiedGithubVault,
} from "@/lib/githubVaultOAuthSchema";

function safeError(error: unknown) {
  if (
    error instanceof GithubVaultError ||
    error instanceof GithubVaultSchemaError
  )
    return error.message;
  return "操作未完成；未建立空白帳本或自動重試。請重新讀取以確認遠端版本。";
}
const statusLabels = {
  owned: "持有中",
  sold: "已售出",
  gifted: "已贈送",
  lost: "已遺失",
};
type Version = VerifiedGithubVault & { sha: string };
type Editor = { id?: number; draft: GithubVaultItemDraft };

export default function GitHubVault() {
  const config = githubVaultConfig();
  const trusted = isTrustedGithubPagesLocation();
  const [authenticated, setAuthenticated] = useState(
    () => !!getGithubVaultAccessToken()
  );
  const [version, setVersion] = useState<Version>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [tab, setTab] = useState<"active" | "trash">("active");
  const [editor, setEditor] = useState<Editor>();
  const transport = useRef<GithubVaultTransport | undefined>(undefined);
  const current = useRef<Version | undefined>(undefined);
  const operation = useRef(0);
  const mutationBusy = useRef(false);

  function clearPrivateView() {
    operation.current++;
    transport.current?.dispose();
    transport.current = undefined;
    current.current = undefined;
    mutationBusy.current = false;
    setVersion(undefined);
    setEditor(undefined);
    setAuthenticated(false);
    setBusy(false);
    setBlocked(false);
    setNotice(undefined);
    setError(undefined);
    setTab("active");
  }

  async function readLedger() {
    const client = transport.current;
    if (!client || !config || mutationBusy.current) return;
    mutationBusy.current = true;
    const epoch = ++operation.current;
    current.current = undefined;
    setVersion(undefined);
    setEditor(undefined);
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    setBlocked(true);
    try {
      const loaded = await client.readLedger();
      const sha = loaded.sha;
      const verified = await verifyGithubVaultBinding(
        loaded.value,
        config.bindingHash
      );
      if (epoch !== operation.current || !getGithubVaultAccessToken()) return;
      const next = { ...verified, sha };
      current.current = next;
      setVersion(next);
      setBlocked(false);
    } catch (failure) {
      if (epoch !== operation.current) return;
      setError(safeError(failure));
      if (
        failure instanceof GithubVaultError &&
        failure.code === "unauthenticated"
      ) {
        clearGithubVaultSession();
        setError("GitHub 授權已失效。資料已從本頁清除，請重新登入。");
      }
    } finally {
      if (epoch === operation.current) {
        mutationBusy.current = false;
        setBusy(false);
      }
    }
  }

  useEffect(() => {
    const unsubscribe = onGithubVaultSessionCleared(clearPrivateView);
    if (config && trusted && getGithubVaultAccessToken()) {
      transport.current = createGithubVaultTransport({
        getAccessToken: getGithubVaultAccessToken,
      });
      void readLedger();
    } else if (getGithubVaultAccessToken()) clearGithubVaultSession();
    return () => {
      unsubscribe();
      operation.current++;
      transport.current?.dispose();
      transport.current = undefined;
      current.current = undefined;
      // Leaving the opt-in route, including browser Back, ends the private session.
      clearGithubVaultSession();
    };
    // Configuration is immutable build-time public metadata, not query/user input.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function save(action: Parameters<typeof changeGithubVaultItem>[2]) {
    const client = transport.current;
    const loaded = current.current;
    if (!client || !loaded || !config || blocked || mutationBusy.current)
      return;
    // Lock before the async hash check, not just before the network write.
    mutationBusy.current = true;
    const epoch = ++operation.current;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const changed = changeGithubVaultItem(
        loaded.document,
        loaded.expected,
        action
      );
      const verified = await verifyGithubVaultBinding(
        changed,
        config.bindingHash
      );
      if (epoch !== operation.current || !getGithubVaultAccessToken()) return;
      // No null SHA, automatic merge/retry, re-created vault, or lossy projection.
      const result = await client.writeLedger(verified.document, loaded.sha);
      if (epoch !== operation.current || !getGithubVaultAccessToken()) return;
      const next = { ...verified, sha: result.sha };
      current.current = next;
      setVersion(next);
      setEditor(undefined);
      setNotice("已儲存至私密 GitHub 帳本。其他欄位與附件參照保持原樣。");
    } catch (failure) {
      if (epoch !== operation.current) return;
      // A conflict or unknown network outcome must require an explicit fresh read.
      setBlocked(true);
      setError(`${safeError(failure)} 請先重新讀取，再手動套用變更。`);
      if (
        failure instanceof GithubVaultError &&
        failure.code === "unauthenticated"
      ) {
        clearGithubVaultSession();
        setError("GitHub 授權已失效；請重新登入後讀取遠端帳本。");
      }
    } finally {
      if (epoch === operation.current) {
        mutationBusy.current = false;
        setBusy(false);
      }
    }
  }

  function openEditor(item?: GithubVaultItem) {
    if (!version || busy || blocked) return;
    setError(undefined);
    setNotice(undefined);
    setEditor(
      item
        ? {
            id: item.id,
            draft: {
              name: item.name,
              categoryId: item.categoryId,
              purchaseAmount: item.purchaseAmount,
              currency: item.currency,
              purchaseDate: item.purchaseDate,
            },
          }
        : {
            draft: {
              name: "",
              categoryId: version.document.tables.categories[0].id,
              purchaseAmount: "",
              currency:
                version.document.tables.users[0]?.preferredCurrency || "",
              purchaseDate: "",
            },
          }
    );
  }

  async function login() {
    setError(undefined);
    try {
      await startGithubVaultLogin();
    } catch {
      setError(
        "GitHub 登入未啟動或未完成。請確認管理員設定與瀏覽器的一次性驗證儲存功能。"
      );
    }
  }

  const active =
    version?.document.tables.items.filter(item => item.deletedAt === null) ??
    [];
  const trash =
    version?.document.tables.items.filter(item => item.deletedAt !== null) ??
    [];
  const records = tab === "active" ? active : trash;
  const canAdd =
    !!version?.document.tables.users.length &&
    !!version.document.tables.categories.length;

  return (
    <main className="mx-auto min-h-screen max-w-7xl space-y-5 px-4 py-6 sm:px-6 sm:py-10">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="mb-2 flex items-center gap-2 text-sm font-medium text-emerald-800 dark:text-emerald-200">
            <LockKeyhole aria-hidden="true" className="h-4 w-4" />
            私人資料 · 獨立授權入口
          </p>
          <h1 className="text-3xl font-semibold tracking-tight">
            私密 GitHub 帳本
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
            只讀取指定私密儲存庫的
            ledger.json。資料與使用者權杖僅保留於此頁的記憶體；離開、重新整理或登出後須重新登入。
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" asChild>
            <Link href="/">返回訪客預覽</Link>
          </Button>
          {authenticated && (
            <Button variant="outline" onClick={clearGithubVaultSession}>
              <LogOut aria-hidden="true" className="mr-2 h-4 w-4" />
              登出並清除資料
            </Button>
          )}
        </div>
      </header>
      {error && (
        <section
          role="alert"
          className="rounded-2xl border border-destructive/30 bg-destructive/5 p-4 text-sm leading-6"
        >
          {error}
        </section>
      )}
      {notice && (
        <p role="status" className="rounded-xl bg-emerald-500/10 p-3 text-sm">
          {notice}
        </p>
      )}
      {!config || !trusted ? (
        <section
          aria-labelledby="vault-unconnected"
          className="space-y-4 rounded-[1.5rem] border bg-card p-6 sm:p-8"
        >
          <h2 id="vault-unconnected" className="text-xl font-semibold">
            尚未連接私密帳本
          </h2>
          <p className="max-w-3xl text-sm leading-7 text-muted-foreground">
            此入口尚未完成管理員的 GitHub App、固定 HTTPS
            授權代理或可信帳本身分設定，或目前不是已核准的 GitHub Pages
            網址。沒有載入任何私人資料；這不是空白帳本。
          </p>
          <p className="text-sm leading-6">
            登入僅允許在
            https://dicky818.github.io/valuable-items-ledger/private/
            啟動。不接受個人存取權杖（PAT）或密碼。
          </p>
          <Button variant="outline" asChild>
            <a
              href={GITHUB_VAULT_REPOSITORY_URL}
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
            >
              在 GitHub 開啟私密儲存庫
            </a>
          </Button>
        </section>
      ) : !authenticated ? (
        <section className="space-y-4 rounded-[1.5rem] border bg-card p-6 sm:p-8">
          <h2 className="text-xl font-semibold">登入後才會讀取私人資料</h2>
          <p className="text-sm leading-7 text-muted-foreground">
            使用 GitHub App 的 PKCE S256
            一次性授權。驗證資料十分鐘後失效；權杖不會存入瀏覽器儲存、網址或公開網站。請使用擁有指定私密儲存庫的
            Dicky818 帳戶。
          </p>
          <Button onClick={() => void login()}>使用 GitHub App 安全登入</Button>
          <p>
            <a
              className="text-sm underline underline-offset-4"
              href={GITHUB_VAULT_REPOSITORY_URL}
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
            >
              改在 GitHub 開啟私密儲存庫
            </a>
          </p>
        </section>
      ) : (
        <>
          <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border bg-emerald-500/5 p-4">
            <p className="text-sm leading-6">
              本次已授權 ·{" "}
              {version ? "私密帳本已通過 v1 驗證" : "尚未載入有效帳本"}
              <br />
              <span className="text-muted-foreground">
                不使用公開預覽、快取或離線帳本作為替代。
              </span>
            </p>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void readLedger()}
            >
              {busy ? "處理中…" : "重新讀取遠端帳本"}
            </Button>
          </section>
          {!version ? (
            <section
              role="status"
              className="rounded-[1.5rem] border border-dashed p-8 text-sm text-muted-foreground"
            >
              {busy
                ? "正在驗證私密儲存庫並讀取帳本…"
                : "尚未取得可驗證的私密帳本。未顯示空白清單，也不會自動建立或覆蓋檔案。"}
            </section>
          ) : (
            <>
              <section className="overflow-hidden rounded-[1.5rem] border bg-card">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b p-4 sm:px-6">
                  <div
                    className="flex flex-wrap gap-2"
                    aria-label="私密物品清單切換"
                  >
                    <Button
                      variant={tab === "active" ? "default" : "outline"}
                      aria-pressed={tab === "active"}
                      onClick={() => setTab("active")}
                    >
                      物品清單（{active.length}）
                    </Button>
                    <Button
                      variant={tab === "trash" ? "default" : "outline"}
                      aria-pressed={tab === "trash"}
                      onClick={() => setTab("trash")}
                    >
                      <ArchiveRestore
                        aria-hidden="true"
                        className="mr-2 h-4 w-4"
                      />
                      回收桶（{trash.length}）
                    </Button>
                  </div>
                  <Button
                    disabled={busy || blocked || !canAdd}
                    onClick={() => openEditor()}
                  >
                    新增私人物品
                  </Button>
                </div>
                {!canAdd && (
                  <p className="border-b px-6 py-3 text-sm text-muted-foreground">
                    新增需要帳本既有的使用者資料與分類；本頁不會自動建立這些來源資料。
                  </p>
                )}
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[660px] text-left text-sm">
                    <caption className="sr-only">
                      {tab === "active" ? "未刪除" : "已刪除"}的私人物品；共{" "}
                      {records.length} 筆
                    </caption>
                    <thead className="bg-muted/40 text-xs text-muted-foreground">
                      <tr>
                        {[
                          "名稱",
                          "分類",
                          "購入日期",
                          "原幣金額",
                          "狀態",
                          "操作",
                        ].map(label => (
                          <th
                            key={label}
                            scope="col"
                            className="px-4 py-3 font-medium"
                          >
                            {label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {records.map(item => (
                        <tr key={item.id} className="border-t align-top">
                          <th
                            scope="row"
                            className="max-w-xs break-words px-4 py-4 font-medium"
                          >
                            {item.name || "（未命名）"}
                          </th>
                          <td className="max-w-44 break-words px-4 py-4">
                            {
                              version.document.tables.categories.find(
                                category => category.id === item.categoryId
                              )?.name
                            }
                          </td>
                          <td className="whitespace-nowrap px-4 py-4">
                            {item.purchaseDate}
                          </td>
                          <td className="whitespace-nowrap px-4 py-4 font-mono tabular-nums">
                            {item.currency} {item.purchaseAmount}
                          </td>
                          <td className="whitespace-nowrap px-4 py-4">
                            {statusLabels[item.status]}
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex flex-wrap gap-2">
                              {tab === "active" ? (
                                <>
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    disabled={busy || blocked}
                                    onClick={() => openEditor(item)}
                                  >
                                    編輯
                                  </Button>
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    disabled={busy || blocked}
                                    onClick={() => {
                                      if (
                                        window.confirm(
                                          "將此物品移至回收桶？附件與原始欄位會保留。"
                                        )
                                      )
                                        void save({
                                          type: "delete",
                                          id: item.id,
                                        });
                                    }}
                                  >
                                    移至回收桶
                                  </Button>
                                </>
                              ) : (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  disabled={busy || blocked}
                                  onClick={() =>
                                    void save({ type: "restore", id: item.id })
                                  }
                                >
                                  還原
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                      {records.length === 0 && (
                        <tr>
                          <td
                            colSpan={6}
                            className="p-8 text-center text-muted-foreground"
                          >
                            {tab === "active"
                              ? "此已驗證的私密帳本目前沒有未刪除物品。"
                              : "此已驗證的私密帳本回收桶目前沒有物品。"}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
              {editor && (
                <ItemEditor
                  key={editor.id ?? "new"}
                  editor={editor}
                  categories={version.document.tables.categories}
                  disabled={busy || blocked}
                  onCancel={() => setEditor(undefined)}
                  onSubmit={draft =>
                    void save(
                      editor.id === undefined
                        ? { type: "add", draft }
                        : { type: "edit", id: editor.id, draft }
                    )
                  }
                />
              )}
            </>
          )}
          <section
            className="rounded-2xl border border-dashed p-4 text-sm leading-6 text-muted-foreground"
            aria-label="私密功能範圍"
          >
            已提供：原始日期與幣別、名稱、分類、清單與回收桶筆數，以及五欄位新增／編輯、軟刪除與還原（SHA
            版本比對及完整 v1
            驗證）。未提供：使用者／分類管理、其他物品欄位編輯、附件預覽或上傳、收據
            OCR、匯入／匯出、匯率查詢與離線同步。既有備註、附件、收據、分析、匯率與其他欄位會原樣保留，不會傳至外部辨識服務。
          </section>
        </>
      )}
    </main>
  );
}

function ItemEditor({
  editor,
  categories,
  disabled,
  onCancel,
  onSubmit,
}: {
  editor: Editor;
  categories: GithubVaultDocument["tables"]["categories"];
  disabled: boolean;
  onCancel: () => void;
  onSubmit: (draft: GithubVaultItemDraft) => void;
}) {
  const [draft, setDraft] = useState(editor.draft);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!disabled) onSubmit(draft);
  }
  return (
    <section
      className="rounded-[1.5rem] border bg-card p-5 sm:p-6"
      aria-labelledby="vault-editor-title"
    >
      <h2 id="vault-editor-title" className="mb-4 text-lg font-semibold">
        {editor.id === undefined ? "新增私人物品" : "編輯私人物品"}
      </h2>
      <form
        onSubmit={submit}
        autoComplete="off"
        className="grid gap-4 sm:grid-cols-2"
      >
        <label className="space-y-2 text-sm">
          <span>名稱</span>
          <Input
            value={draft.name}
            required
            maxLength={100}
            disabled={disabled}
            onChange={event => setDraft({ ...draft, name: event.target.value })}
          />
        </label>
        <label className="space-y-2 text-sm">
          <span>分類</span>
          <select
            className="h-10 w-full rounded-md border bg-background px-3"
            value={draft.categoryId}
            disabled={disabled}
            onChange={event =>
              setDraft({ ...draft, categoryId: Number(event.target.value) })
            }
          >
            {categories.map(category => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        </label>
        <div className="space-y-2 text-sm">
          <label htmlFor="vault-purchase-amount">購入金額（小數兩位）</label>
          <Input
            id="vault-purchase-amount"
            aria-describedby="vault-decimal-help"
            value={draft.purchaseAmount}
            required
            inputMode="decimal"
            pattern="-?(0|[1-9][0-9]{0,9})\.[0-9]{2}"
            placeholder="123.45"
            disabled={disabled}
            onChange={event =>
              setDraft({ ...draft, purchaseAmount: event.target.value })
            }
          />
          <p id="vault-decimal-help" className="text-xs text-muted-foreground">
            保留精確字串，不進行四捨五入或匯率換算。
          </p>
        </div>
        <label className="space-y-2 text-sm">
          <span>幣別</span>
          <Input
            value={draft.currency}
            required
            maxLength={3}
            disabled={disabled}
            onChange={event =>
              setDraft({ ...draft, currency: event.target.value })
            }
          />
        </label>
        <label className="space-y-2 text-sm">
          <span>購入日期</span>
          <Input
            type="date"
            value={draft.purchaseDate}
            required
            disabled={disabled}
            onChange={event =>
              setDraft({ ...draft, purchaseDate: event.target.value })
            }
          />
        </label>
        <p className="text-xs leading-6 text-muted-foreground">
          只變更上列五欄與更新時間；新增物品預設為持有中，選填欄位為
          null。現有資料的其他欄位、順序與關聯不會刪除。
        </p>
        <div className="flex gap-2 sm:col-span-2">
          <Button type="submit" disabled={disabled}>
            {disabled ? "儲存中…" : "儲存至私密帳本"}
          </Button>
          <Button type="button" variant="outline" onClick={onCancel}>
            取消
          </Button>
        </div>
      </form>
    </section>
  );
}
