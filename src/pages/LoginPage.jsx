import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Banner, Button, Divider, Input, Spin, Toast } from "@douyinfe/semi-ui";
import { IconLock } from "@douyinfe/semi-icons";
import icon from "../assets/icon_dark_64.png";
import { useAuth } from "../context/AuthContext";
import { useSettings, useThemedPage } from "../hooks";

export default function LoginPage() {
  useThemedPage();
  const { user, authConfig, loading, login, setupAdmin } = useAuth();
  const { settings } = useSettings();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(searchParams.get("error") || "");

  const isDark = settings.mode === "dark";
  const rawNext = searchParams.get("next") || "/";
  const safeNext =
    rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "/";

  useEffect(() => {
    if (!loading && user) {
      navigate(safeNext, { replace: true });
    }
  }, [loading, user, navigate, safeNext]);

  useEffect(() => {
    document.title = authConfig.needsSetup
      ? "Initial Setup | drawDB"
      : "Sign In | drawDB";
  }, [authConfig.needsSetup]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      if (authConfig.needsSetup) {
        await setupAdmin({ name: name.trim(), email: email.trim(), password });
        Toast.success("Administrator account created");
      } else {
        await login({ email: email.trim(), password });
      }
      navigate(safeNext, { replace: true });
    } catch (err) {
      setError(err.message || "Authentication failed");
    } finally {
      setSubmitting(false);
    }
  };

  const handleOidcLogin = () => {
    const query =
      safeNext && safeNext !== "/"
        ? `?next=${encodeURIComponent(safeNext)}`
        : "";
    window.location.href = `/api/auth/oidc/login${query}`;
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-zinc-50 dark:bg-zinc-950">
        <Spin size="large" />
      </div>
    );
  }

  return (
    <div
      className={`min-h-screen flex items-center justify-center px-4 py-12 ${
        isDark ? "bg-zinc-950 text-zinc-100" : "bg-zinc-50 text-zinc-900"
      }`}
    >
      <div
        className={`w-full max-w-md rounded-xl border p-8 shadow-sm ${
          isDark
            ? "bg-zinc-900 border-zinc-800"
            : "bg-white border-zinc-200"
        }`}
      >
        <div className="flex flex-col items-center text-center mb-6">
          <img src={icon} alt="drawDB" className="h-12 w-12 rounded-lg mb-3" />
          <h1 className="text-2xl font-bold tracking-tight">drawDB</h1>
          <p className="text-sm text-zinc-500 mt-1">
            {authConfig.needsSetup
              ? "Create the initial administrator account"
              : "Sign in to access your database workspaces"}
          </p>
        </div>

        {error && (
          <Banner
            className="mb-4"
            fullMode={false}
            type="danger"
            description={error}
            onClose={() => setError("")}
          />
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {authConfig.needsSetup && (
            <div>
              <label className="block text-sm font-medium mb-1">
                Full name
              </label>
              <Input
                size="large"
                placeholder="Admin"
                value={name}
                onChange={setName}
                autoComplete="name"
                required
              />
            </div>
          )}

          <div>
            <label className="block text-sm font-medium mb-1">Email</label>
            <Input
              size="large"
              type="email"
              placeholder="you@company.com"
              value={email}
              onChange={setEmail}
              autoComplete="email"
              required
            />
          </div>

          <div>
            <label className="block text-sm font-medium mb-1">Password</label>
            <Input
              size="large"
              mode="password"
              placeholder={
                authConfig.needsSetup ? "At least 8 characters" : "Password"
              }
              value={password}
              onChange={setPassword}
              autoComplete={
                authConfig.needsSetup ? "new-password" : "current-password"
              }
              required
            />
          </div>

          <Button
            htmlType="submit"
            type="primary"
            theme="solid"
            size="large"
            block
            loading={submitting}
          >
            {authConfig.needsSetup ? "Create Admin & Continue" : "Sign in"}
          </Button>
        </form>

        {!authConfig.needsSetup && authConfig.oidcEnabled && (
          <>
            <Divider margin="20px">
              <span className="text-xs text-zinc-500">OR</span>
            </Divider>
            <Button
              size="large"
              block
              theme="light"
              type="primary"
              icon={<IconLock />}
              onClick={handleOidcLogin}
            >
              Sign in with {authConfig.oidcProviderName || "Keycloak"}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
