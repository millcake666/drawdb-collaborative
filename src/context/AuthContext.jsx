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

  const value = useMemo(
    () => ({
      user,
      authConfig,
      loading,
      login,
      logout,
      setupAdmin,
      refreshUser,
      reloadAuth: bootstrap,
    }),
    [user, authConfig, loading, login, logout, setupAdmin, refreshUser, bootstrap],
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
