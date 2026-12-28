import { useState, type FormEvent } from "react";
import { apiClient, ApiError } from "@/lib/api";
import type { AuthMe } from "@/lib/types";
import { tr } from "@/lib/i18n";
import { useTranslation } from "@/app/preferences";
import { Input } from "@/components/ui/input";
import { ShimmerButton } from "@/components/ui/shimmer-button";

export function Login({ onSuccess }: { onSuccess: (me: AuthMe) => void }) {
  const { lang } = useTranslation();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!username.trim() || !password) {
      setError(tr(lang, "请输入用户名和密码。", "Enter your username and password."));
      return;
    }
    setPending(true);
    setError(null);
    try {
      await apiClient.login(username.trim(), password);
      const me = await apiClient.me();
      onSuccess(me);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 401) {
          setError(tr(lang, "用户名或密码不正确。", "Incorrect username or password."));
        } else if (err.status === 429) {
          setError(
            tr(lang, "尝试次数过多，请稍后再试。", "Too many attempts. Please wait a moment and try again."),
          );
        } else {
          setError(tr(lang, "登录失败，请稍后再试。", "Could not sign in. Please try again."));
        }
      } else {
        setError(tr(lang, "无法连接到笔记库服务。", "Could not reach the vault service."));
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="login-page flex min-h-dvh items-center justify-center bg-muted pt-[calc(20px+env(safe-area-inset-top,0px))] pr-[max(20px,env(safe-area-inset-right,0px))] pb-[calc(20px+env(safe-area-inset-bottom,0px))] pl-[max(20px,env(safe-area-inset-left,0px))]">
      <form className="login-card group w-[min(380px,100%)] rounded-2xl border border-[color:var(--border)] bg-card px-[30px] pt-8 pb-[26px] shadow-[var(--shadow-lg)] [&_.logo]:mb-[15px] [&_.logo]:size-10 [&_.logo]:rounded-[11px] [&_h1]:mt-0 [&_h1]:mb-1.5 [&_h1]:text-[22px] [&_h1]:font-[720] [&_h1]:tracking-[-0.01em] [&_label]:mb-1.5 [&_label]:block [&_label]:text-[13px] [&_label]:font-semibold" onSubmit={submit} autoComplete="on">
        <img className="logo block size-7 shrink-0 rounded-lg transition-transform duration-[240ms] ease-[cubic-bezier(0.34,1.56,0.64,1)] group-hover:-rotate-6 group-hover:scale-[1.07] motion-reduce:transition-none motion-reduce:group-hover:transform-none" src="/favicon.svg" alt="Mica" />
        <h1>{tr(lang, "登录 Mica", "Sign in to Mica")}</h1>
        <p className="login-sub mt-0 mb-5 text-[13.5px] leading-[1.6] text-muted-foreground">
          {tr(
            lang,
            "这是你的私人笔记库，用用户名和密码登录。",
            "This is your private vault. Sign in with your username and password.",
          )}
        </p>
        {error && (
          <div className="login-error mb-3.5 rounded-[9px] border border-[color:rgba(224,62,62,0.4)] bg-[rgba(224,62,62,0.08)] px-3 py-[9px] text-[13px] leading-[1.55] text-[#c22e2e]" role="alert">
            {error}
          </div>
        )}
        <label htmlFor="login-username">{tr(lang, "用户名", "Username")}</label>
        <Input
          className="mb-3.5 h-[42px]! rounded-[9px] border-[color:var(--border-strong)] bg-background px-3 text-[15px] text-foreground shadow-none md:text-[15px] dark:bg-background focus-visible:border-[color:var(--link)] focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:ring-0"
          id="login-username"
          name="username"
          autoComplete="username"
          spellCheck={false}
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          autoFocus
        />
        <label htmlFor="login-password">{tr(lang, "密码", "Password")}</label>
        <Input
          className="mb-3.5 h-[42px]! rounded-[9px] border-[color:var(--border-strong)] bg-background px-3 text-[15px] text-foreground shadow-none md:text-[15px] dark:bg-background focus-visible:border-[color:var(--link)] focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:ring-0"
          id="login-password"
          name="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <ShimmerButton
          type="submit"
          className="btn btn-primary login-submit h-8 gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 active:scale-[0.98] disabled:opacity-45 [&_svg:not([class*='size-'])]:size-auto bg-primary text-primary-foreground shadow-[var(--shadow-sm)] hover:opacity-[0.88] mt-0.5 h-[42px] w-full border-transparent text-[15px]"
          background="var(--primary)"
          borderRadius="8px"
          disabled={pending}
        >
          {pending ? tr(lang, "正在登录…", "Signing in…") : tr(lang, "登录", "Sign in")}
        </ShimmerButton>
        <p className="login-foot mt-[18px] mb-0 text-xs leading-[1.65] text-muted-foreground">
          {tr(lang, "忘记密码？请联系部署者重置。", "Forgot your password? Ask the person who deployed this vault to reset it.")}
        </p>
      </form>
    </div>
  );
}
