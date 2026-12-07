import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import {
  clearGithubVaultSession,
  completeGithubVaultLogin,
  GITHUB_VAULT_REPOSITORY_URL,
} from "@/lib/githubVaultOAuth";

export default function GitHubVaultCallback() {
  const [, navigate] = useLocation();
  const [error, setError] = useState(false);
  const attempt = useRef<Promise<void> | undefined>(undefined);
  const live = useRef(false);
  const transferred = useRef(false);
  useEffect(() => {
    let mounted = true;
    live.current = true;
    // One attempt even under React's effect replay; verifier/state are consumed.
    attempt.current ??= completeGithubVaultLogin();
    void attempt.current
      .then(() => {
        if (mounted) {
          transferred.current = true;
          navigate("/private/", { replace: true });
        }
      })
      .catch(() => {
        if (mounted) {
          clearGithubVaultSession();
          setError(true);
        }
      });
    return () => {
      mounted = false;
      live.current = false;
      queueMicrotask(() => {
        if (!live.current && !transferred.current) clearGithubVaultSession();
      });
    };
  }, [navigate]);
  return (
    <main className="mx-auto min-h-screen max-w-2xl space-y-5 px-5 py-12">
      <h1 className="text-3xl font-semibold tracking-tight">
        GitHub App 授權回呼
      </h1>
      <section
        className="space-y-4 rounded-[1.5rem] border bg-card p-6"
        role={error ? "alert" : "status"}
      >
        <h2 className="text-lg font-semibold">
          {error ? "授權未完成，尚未連接" : "正在完成一次性安全授權…"}
        </h2>
        <p className="text-sm leading-7 text-muted-foreground">
          {error
            ? "回呼、十分鐘有效期限、一次性驗證或固定授權代理未通過檢查。沒有載入私密帳本，也不會顯示替代的空白資料。請返回私密入口重新登入。"
            : "網址中的授權參數已清除。權杖只會留在本次頁面記憶體，不會儲存於瀏覽器或公開網站。"}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" asChild>
            <Link href="/private/" onClick={clearGithubVaultSession}>
              返回私密入口
            </Link>
          </Button>
          <Button variant="outline" asChild>
            <Link href="/" onClick={clearGithubVaultSession}>
              返回訪客預覽
            </Link>
          </Button>
        </div>
        {error && (
          <a
            className="inline-block text-sm underline underline-offset-4"
            href={GITHUB_VAULT_REPOSITORY_URL}
            target="_blank"
            rel="noopener noreferrer"
            referrerPolicy="no-referrer"
          >
            在 GitHub 開啟私密儲存庫
          </a>
        )}
      </section>
    </main>
  );
}
