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
    <div className="login-page">
      <form className="login-card" onSubmit={submit} autoComplete="on">
        <img className="logo" src="/favicon.svg" alt="Mica" />
        <h1>{tr(lang, "登录 Mica", "Sign in to Mica")}</h1>
        <p className="login-sub">
          {tr(
            lang,
            "这是你的私人笔记库，用用户名和密码登录。",
            "This is your private vault. Sign in with your username and password.",
          )}
        </p>
        {error && (
          <div className="login-error" role="alert">
            {error}
          </div>
        )}
        <label htmlFor="login-username">{tr(lang, "用户名", "Username")}</label>
        <Input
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
          id="login-password"
          name="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <ShimmerButton
          type="submit"
          className="btn btn-primary login-submit"
          background="var(--primary)"
          borderRadius="8px"
          disabled={pending}
        >
          {pending ? tr(lang, "正在登录…", "Signing in…") : tr(lang, "登录", "Sign in")}
        </ShimmerButton>
        <p className="login-foot">
          {tr(lang, "忘记密码？请联系部署者重置。", "Forgot your password? Ask the person who deployed this vault to reset it.")}
        </p>
      </form>
    </div>
  );
}
