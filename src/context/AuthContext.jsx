import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { Navigate, useLocation } from "react-router-dom";
import { Spin } from "@douyinfe/semi-ui";
import { authApi } from "../api/auth";

export const AuthContext = createContext(null);

export const DEFAULT_AUTO_LAYOUT_PREFS = {
  mode: "SMART_2D",
  spacingPercent: 100,
  avoidLabelCollisions: true,
  reorderFields: false,
  freezeTop: ["id"],
  freezeBottom: ["created_at", "updated_at"],
};

function mergeAutoLayoutPrefs(raw) {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_AUTO_LAYOUT_PREFS };
  const parsedSpacing = Number(raw.spacingPercent);
  const spacingPercent = Number.isFinite(parsedSpacing)
    ? Math.round(Math.min(500, Math.max(5, parsedSpacing)))
    : DEFAULT_AUTO_LAYOUT_PREFS.spacingPercent;
  return {
    mode: ["SMART_2D", "RIGHT", "DOWN"].includes(raw.mode)
      ? raw.mode
      : DEFAULT_AUTO_LAYOUT_PREFS.mode,
    spacingPercent,
    avoidLabelCollisions:
      typeof raw.avoidLabelCollisions === "boolean"
        ? raw.avoidLabelCollisions
        : DEFAULT_AUTO_LAYOUT_PREFS.avoidLabelCollisions,
    reorderFields:
      typeof raw.reorderFields === "boolean"
        ? raw.reorderFields
        : DEFAULT_AUTO_LAYOUT_PREFS.reorderFields,
    freezeTop: Array.isArray(raw.freezeTop)
      ? raw.freezeTop
      : [...DEFAULT_AUTO_LAYOUT_PREFS.freezeTop],
    freezeBottom: Array.isArray(raw.freezeBottom)
      ? raw.freezeBottom
      : [...DEFAULT_AUTO_LAYOUT_PREFS.freezeBottom],
  };
}

export function useAuth() {
  return useContext(AuthContext);
}

export default function AuthContextProvider({ children }) {
  const [user, setUser] = useState(null);
  const [authConfig, setAuthConfig] = useState({
    localAuthEnabled: true,
    oidcEnabled: false,
    oidcProviderName: "Keycloak",
    needsSetup: false,
  });
  const [loading, setLoading] = useState(true);

  const bootstrap = useCallback(async () => {
    setLoading(true);
    try {
      const cfg = await authApi.getConfig();
      setAuthConfig(cfg);
      if (cfg.needsSetup) {
        setUser(null);
      } else {
        try {
          const me = await authApi.me();
          setUser(me.user);
        } catch {
          setUser(null);
        }
      }
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  const login = useCallback(async ({ email, password }) => {
    const result = await authApi.login({ email, password });
    setUser(result.user);
    setAuthConfig((prev) => ({ ...prev, needsSetup: false }));
    return result.user;
  }, []);

  const setupAdmin = useCallback(async ({ name, email, password }) => {
    const result = await authApi.setup({ name, email, password });
    setUser(result.user);
    setAuthConfig((prev) => ({ ...prev, needsSetup: false }));
    return result.user;
  }, []);

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } finally {
      setUser(null);
    }
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const me = await authApi.me();
      setUser(me.user);
      return me.user;
    } catch {
      setUser(null);
      return null;
    }
  }, []);

  const autoLayoutPrefs = useMemo(
    () => mergeAutoLayoutPrefs(user?.preferences?.autoLayout),
    [user?.preferences?.autoLayout],
  );

  const updateAutoLayoutPrefs = useCallback(
    async (partial) => {
      const nextLayout = mergeAutoLayoutPrefs({
        ...autoLayoutPrefs,
        ...partial,
      });
      setUser((prev) =>
        prev
          ? {
              ...prev,
              preferences: {
                ...(prev.preferences || {}),
                autoLayout: nextLayout,
              },
            }
          : prev,
      );
      try {
        const res = await authApi.updatePreferences({ autoLayout: nextLayout });
        if (res?.user) {
          setUser(res.user);
        }
        return nextLayout;
      } catch (err) {
        console.warn("Failed to persist auto-layout preferences:", err);
        return nextLayout;
      }
    },
    [autoLayoutPrefs],
  );

  const value = useMemo(
    () => ({
      user,
      authConfig,
      loading,
      autoLayoutPrefs,
      updateAutoLayoutPrefs,
      login,
      logout,
      setupAdmin,
      refreshUser,
      reloadAuth: bootstrap,
    }),
    [
      user,
      authConfig,
      loading,
      autoLayoutPrefs,
      updateAutoLayoutPrefs,
      login,
      logout,
      setupAdmin,
      refreshUser,
      bootstrap,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function ProtectedRoute({ children }) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-zinc-50 dark:bg-zinc-950">
        <Spin size="large" tip="Loading..." />
      </div>
    );
  }

  if (!user) {
    const next = `${location.pathname}${location.search}`;
    const target =
      next && next !== "/"
        ? `/login?next=${encodeURIComponent(next)}`
        : "/login";
    return <Navigate to={target} replace />;
  }

  return children;
}

export function AdminRoute({ children }) {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-zinc-50 dark:bg-zinc-950">
        <Spin size="large" tip="Loading..." />
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (user.role !== "admin") {
    return <Navigate to="/" replace />;
  }

  return children;
}
