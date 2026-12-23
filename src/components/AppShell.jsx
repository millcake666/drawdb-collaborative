import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Button, Input, Modal, Tag, Toast } from "@douyinfe/semi-ui";
import {
  IconExit,
  IconFolder,
  IconKey,
  IconMoon,
  IconPlus,
  IconSetting,
  IconSun,
} from "@douyinfe/semi-icons";
import icon from "../assets/icon_dark_64.png";
import { useAuth } from "../context/AuthContext";
import { useSettings, useThemedPage } from "../hooks";
import { workspaceApi } from "../api/workspaces";

export default function AppShell({
  workspaces = [],
  activeWorkspaceId = null,
  onWorkspaceCreated = null,
  children,
}) {
  useThemedPage();
  const { user, logout } = useAuth();
  const { settings, setSettings } = useSettings();
  const location = useLocation();
  const navigate = useNavigate();

  const [showCreateWs, setShowCreateWs] = useState(false);
  const [wsName, setWsName] = useState("");
  const [wsDesc, setWsDesc] = useState("");
  const [creatingWs, setCreatingWs] = useState(false);

  const isDark = settings.mode === "dark";

  const handleToggleTheme = () => {
    setSettings((prev) => ({
      ...prev,
      mode: prev.mode === "dark" ? "light" : "dark",
    }));
  };

  const handleLogout = async () => {
    await logout();
    navigate("/login", { replace: true });
  };

  const handleCreateWorkspace = async () => {
    if (!wsName.trim()) {
      Toast.warning("Workspace name is required");
      return;
    }
    setCreatingWs(true);
    try {
      const { workspace } = await workspaceApi.create({
        name: wsName.trim(),
        description: wsDesc.trim(),
      });
      setWsName("");
      setWsDesc("");
      setShowCreateWs(false);
      Toast.success(`Workspace "${workspace.name}" created`);
      if (onWorkspaceCreated) {
        onWorkspaceCreated(workspace);
      } else {
        navigate(`/workspaces/${workspace.id}`);
      }
    } catch (error) {
      Toast.error(error.message || "Failed to create workspace");
    } finally {
      setCreatingWs(false);
    }
  };

  return (
    <div
      className={`min-h-screen flex ${
        isDark ? "bg-zinc-950 text-zinc-100" : "bg-zinc-50 text-zinc-900"
      }`}
    >
      <aside
        className={`w-64 shrink-0 border-r flex flex-col justify-between ${
          isDark
            ? "bg-zinc-900 border-zinc-800"
            : "bg-white border-zinc-200"
        }`}
      >
        <div className="flex flex-col min-h-0 flex-1">
          <div
            className={`px-4 py-4 border-b flex items-center justify-between ${
              isDark ? "border-zinc-800" : "border-zinc-200"
            }`}
          >
            <Link to="/" className="flex items-center gap-2.5 no-underline">
              <img src={icon} alt="drawDB" className="h-8 w-8 rounded" />
              <div className="leading-tight">
                <div
                  className={`font-bold text-base ${
                    isDark ? "text-zinc-100" : "text-zinc-900"
                  }`}
                >
                  drawDB
                </div>
                <div className="text-[11px] text-zinc-500">
                  Collaborative Studio
                </div>
              </div>
            </Link>
          </div>

          <div className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
            <div>
              <div className="flex items-center justify-between px-2 mb-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                  Workspaces
                </span>
                {user?.role === "admin" && (
                  <button
                    type="button"
                    onClick={() => setShowCreateWs(true)}
                    title="New workspace"
                    className={`p-1 rounded transition-colors ${
                      isDark
                        ? "hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100"
                        : "hover:bg-zinc-100 text-zinc-500 hover:text-zinc-900"
                    }`}
                  >
                    <IconPlus size="small" />
                  </button>
                )}
              </div>
              <nav className="space-y-1">
                {workspaces.length === 0 ? (
                  <div className="px-2 py-2 text-xs text-zinc-500">
                    No workspaces yet
                  </div>
                ) : (
                  workspaces.map((ws) => {
                    const active = activeWorkspaceId === ws.id;
                    return (
                      <Link
                        key={ws.id}
                        to={`/workspaces/${ws.id}`}
                        className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-sm no-underline transition-colors ${
                          active
                            ? isDark
                              ? "bg-sky-900/50 text-sky-200 font-medium"
                              : "bg-sky-50 text-sky-800 font-medium"
                            : isDark
                              ? "text-zinc-300 hover:bg-zinc-800"
                              : "text-zinc-700 hover:bg-zinc-100"
                        }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <IconFolder size="small" className="shrink-0 opacity-75" />
                          <span className="truncate">{ws.name}</span>
                        </span>
                        <span className="text-xs text-zinc-500 shrink-0">
                          {ws.diagramCount ?? 0}
                        </span>
                      </Link>
                    );
                  })
                )}
              </nav>
            </div>

            <div>
              <div className="px-2 mb-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                Manage
              </div>
              <nav className="space-y-1">
                <Link
                  to="/settings/api-keys"
                  className={`flex items-center gap-2 px-2.5 py-2 rounded-md text-sm no-underline transition-colors ${
                    location.pathname === "/settings/api-keys"
                      ? isDark
                        ? "bg-sky-900/50 text-sky-200 font-medium"
                        : "bg-sky-50 text-sky-800 font-medium"
                      : isDark
                        ? "text-zinc-300 hover:bg-zinc-800"
                        : "text-zinc-700 hover:bg-zinc-100"
                  }`}
                >
                  <IconKey size="small" className="opacity-75" />
                  <span>API Keys &amp; MCP</span>
                </Link>
                {user?.role === "admin" && (
                  <Link
                    to="/admin"
                    className={`flex items-center gap-2 px-2.5 py-2 rounded-md text-sm no-underline transition-colors ${
                      location.pathname === "/admin"
                        ? isDark
                          ? "bg-sky-900/50 text-sky-200 font-medium"
                          : "bg-sky-50 text-sky-800 font-medium"
                        : isDark
                          ? "text-zinc-300 hover:bg-zinc-800"
                          : "text-zinc-700 hover:bg-zinc-100"
                    }`}
                  >
                    <IconSetting size="small" className="opacity-75" />
                    <span>Admin Panel</span>
                  </Link>
                )}
              </nav>
            </div>
          </div>
        </div>

        <div
          className={`p-3 border-t space-y-3 ${
            isDark ? "border-zinc-800" : "border-zinc-200"
          }`}
        >
          <div className="flex items-start justify-between gap-2 px-1">
            <div className="min-w-0">
              <div className="text-sm font-medium truncate">
                {user?.name || user?.email}
              </div>
              <div className="text-xs text-zinc-500 truncate">{user?.email}</div>
            </div>
            <Tag
              size="small"
              color={user?.role === "admin" ? "blue" : "grey"}
              className="shrink-0"
            >
              {user?.role === "admin" ? "Admin" : "User"}
            </Tag>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="small"
              theme="borderless"
              type="tertiary"
              icon={isDark ? <IconSun /> : <IconMoon />}
              onClick={handleToggleTheme}
              title={isDark ? "Light mode" : "Dark mode"}
            />
            <Button
              size="small"
              theme="light"
              type="tertiary"
              icon={<IconExit />}
              onClick={handleLogout}
              className="flex-1"
            >
              Sign out
            </Button>
          </div>
        </div>
      </aside>

      <main className="flex-1 min-w-0 overflow-y-auto">{children}</main>

      <Modal
        title="Create Workspace"
        visible={showCreateWs}
        onCancel={() => setShowCreateWs(false)}
        onOk={handleCreateWorkspace}
        okText="Create"
        confirmLoading={creatingWs}
        centered
      >
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium mb-1">Name</label>
            <Input
              placeholder="e.g. Payments, Core Platform"
              value={wsName}
              onChange={setWsName}
              onEnterPress={handleCreateWorkspace}
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">
              Description (optional)
            </label>
            <Input
              placeholder="Database schemas for this team"
              value={wsDesc}
              onChange={setWsDesc}
              onEnterPress={handleCreateWorkspace}
            />
          </div>
        </div>
      </Modal>
    </div>
  );
}
