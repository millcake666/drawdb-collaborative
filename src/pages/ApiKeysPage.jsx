import { useCallback, useEffect, useState } from "react";
import {
  Banner,
  Button,
  CheckboxGroup,
  Input,
  Modal,
  Popconfirm,
  Table,
  Tag,
  Toast,
} from "@douyinfe/semi-ui";
import { IconCopy, IconDelete, IconPlus } from "@douyinfe/semi-icons";
import AppShell from "../components/AppShell";
import { authApi } from "../api/auth";
import { workspaceApi } from "../api/workspaces";
import { useSettings } from "../hooks";

const DEFAULT_SCOPES = ["diagrams:read", "diagrams:write", "workspaces:read"];

export default function ApiKeysPage() {
  const { settings } = useSettings();
  const isDark = settings.mode === "dark";

  const [workspaces, setWorkspaces] = useState([]);
  const [apiKeys, setApiKeys] = useState([]);
  const [loading, setLoading] = useState(true);

  const [showCreate, setShowCreate] = useState(false);
  const [keyName, setKeyName] = useState("");
  const [scopes, setScopes] = useState(DEFAULT_SCOPES);
  const [creating, setCreating] = useState(false);
  const [createdToken, setCreatedToken] = useState(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [ws, keys] = await Promise.all([
        workspaceApi.list(),
        authApi.listApiKeys(),
      ]);
      setWorkspaces(ws);
      setApiKeys(keys.apiKeys || []);
    } catch (error) {
      Toast.error(error.message || "Failed to load API keys");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    document.title = "API Keys & MCP | drawDB";
    loadData();
  }, [loadData]);

  const handleCreate = async () => {
    if (!keyName.trim()) {
      Toast.warning("Key name is required");
      return;
    }
    setCreating(true);
    try {
      const res = await authApi.createApiKey({ name: keyName.trim(), scopes });
      setCreatedToken(res.token);
      setShowCreate(false);
      setKeyName("");
      setScopes(DEFAULT_SCOPES);
      loadData();
    } catch (error) {
      Toast.error(error.message || "Failed to create API key");
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (id) => {
    try {
      await authApi.revokeApiKey(id);
      Toast.success("API key revoked");
      loadData();
    } catch (error) {
      Toast.error(error.message || "Failed to revoke API key");
    }
  };

  const copyText = async (text, label = "Copied") => {
    try {
      await navigator.clipboard.writeText(text);
      Toast.success(label);
    } catch {
      Toast.info(text);
    }
  };

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        drawdb: {
          url: `${window.location.protocol}//${window.location.hostname}:8090/mcp`,
          headers: {
            Authorization: "Bearer ddb_your_api_key_here",
          },
        },
      },
    },
    null,
    2,
  );

  const columns = [
    { title: "Name", dataIndex: "name" },
    {
      title: "Prefix",
      dataIndex: "prefix",
      render: (p) => <code className="text-xs">{p}...</code>,
    },
    {
      title: "Scopes",
      dataIndex: "scopes",
      render: (list) => (
        <div className="flex flex-wrap gap-1">
          {(list || []).map((s) => (
            <Tag key={s} size="small" color="blue">
              {s}
            </Tag>
          ))}
        </div>
      ),
    },
    {
      title: "Last Used",
      dataIndex: "lastUsedAt",
      render: (v) => (v ? new Date(v).toLocaleString() : "Never"),
    },
    {
      title: "Created",
      dataIndex: "createdAt",
      render: (v) => (v ? new Date(v).toLocaleString() : "—"),
    },
    {
      title: "Actions",
      width: 90,
      render: (_v, row) => (
        <Popconfirm
          title="Revoke API key?"
          content="Any MCP clients or scripts using this key will immediately stop working."
          okText="Revoke"
          okType="danger"
          onConfirm={() => handleRevoke(row.id)}
        >
          <Button
            size="small"
            theme="borderless"
            type="danger"
            icon={<IconDelete />}
          />
        </Popconfirm>
      ),
    },
  ];

  return (
    <AppShell workspaces={workspaces}>
      <div className="max-w-5xl mx-auto px-8 py-8 space-y-8">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">
              API Keys &amp; MCP
            </h1>
            <p className="text-sm text-zinc-500 mt-1">
              Create personal API keys to connect AI agents (via MCP) or scripts
              with your exact workspace permissions.
            </p>
          </div>
          <Button
            type="primary"
            theme="solid"
            icon={<IconPlus />}
            onClick={() => setShowCreate(true)}
          >
            New API Key
          </Button>
        </div>

        <Table
          rowKey="id"
          columns={columns}
          dataSource={apiKeys}
          loading={loading}
          pagination={false}
          empty={
            <div className="py-8 text-center text-zinc-500">
              No active API keys yet.
            </div>
          }
        />

        <div
          className={`rounded-xl border p-6 ${
            isDark
              ? "bg-zinc-900 border-zinc-800"
              : "bg-white border-zinc-200"
          }`}
        >
          <div className="flex items-center justify-between mb-3">
            <div>
              <h2 className="text-base font-semibold">
                MCP Client Configuration
              </h2>
              <p className="text-xs text-zinc-500 mt-0.5">
                Use this snippet in Claude Code, Cursor, or Antigravity to let
                agents read and edit your diagrams with live browser updates.
              </p>
            </div>
            <Button
              size="small"
              icon={<IconCopy />}
              onClick={() => copyText(mcpSnippet, "MCP config copied")}
            >
              Copy
            </Button>
          </div>
          <pre
            className={`text-xs rounded-lg p-4 overflow-x-auto ${
              isDark ? "bg-zinc-950 text-zinc-200" : "bg-zinc-100 text-zinc-800"
            }`}
          >
            {mcpSnippet}
          </pre>
        </div>
      </div>

      <Modal
        title="Create API Key"
        visible={showCreate}
        onCancel={() => setShowCreate(false)}
        onOk={handleCreate}
        confirmLoading={creating}
        okText="Generate"
        centered
      >
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium mb-1">Key name</label>
            <Input
              placeholder="e.g. Claude Code / Cursor MCP"
              value={keyName}
              onChange={setKeyName}
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-2">Scopes</label>
            <CheckboxGroup
              direction="vertical"
              value={scopes}
              onChange={setScopes}
              options={[
                { label: "workspaces:read — List accessible workspaces", value: "workspaces:read" },
                { label: "diagrams:read — Read diagrams and schemas", value: "diagrams:read" },
                { label: "diagrams:write — Create, edit, and delete diagrams", value: "diagrams:write" },
              ]}
            />
          </div>
        </div>
      </Modal>

      <Modal
        title="API Key Created"
        visible={Boolean(createdToken)}
        onCancel={() => setCreatedToken(null)}
        onOk={() => setCreatedToken(null)}
        hasCancel={false}
        okText="Done"
        centered
      >
        <Banner
          fullMode={false}
          type="warning"
          className="mb-4"
          description="Copy this API key now. You will not be able to see it again."
        />
        <div className="flex items-center gap-2">
          <Input value={createdToken || ""} readOnly />
          <Button
            icon={<IconCopy />}
            onClick={() => copyText(createdToken || "", "API key copied")}
          >
            Copy
          </Button>
        </div>
      </Modal>
    </AppShell>
  );
}
