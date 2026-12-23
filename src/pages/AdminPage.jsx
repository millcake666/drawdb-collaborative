import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Button,
  Input,
  Modal,
  Popconfirm,
  Select,
  Switch,
  TabPane,
  Table,
  Tabs,
  Tag,
  Toast,
} from "@douyinfe/semi-ui";
import {
  IconDelete,
  IconEdit,
  IconKey,
  IconPlus,
  IconUserGroup,
} from "@douyinfe/semi-icons";
import AppShell from "../components/AppShell";
import { useAuth } from "../context/AuthContext";
import { adminApi } from "../api/admin";
import { workspaceApi } from "../api/workspaces";

export default function AdminPage() {
  const { user: currentUser } = useAuth();
  const [users, setUsers] = useState([]);
  const [workspaces, setWorkspaces] = useState([]);
  const [loadingUsers, setLoadingUsers] = useState(true);
  const [loadingWorkspaces, setLoadingWorkspaces] = useState(true);

  // Create user modal
  const [showCreateUser, setShowCreateUser] = useState(false);
  const [newUser, setNewUser] = useState({
    name: "",
    email: "",
    password: "",
    role: "user",
  });
  const [creatingUser, setCreatingUser] = useState(false);

  // Reset password modal
  const [passwordTarget, setPasswordTarget] = useState(null);
  const [newPassword, setNewPassword] = useState("");

  // Workspace modal (create / edit)
  const [wsModal, setWsModal] = useState(null);
  const [wsForm, setWsForm] = useState({ name: "", description: "" });

  // Members modal
  const [membersWs, setMembersWs] = useState(null);
  const [wsMembers, setWsMembers] = useState([]);
  const [selectedUserId, setSelectedUserId] = useState("");

  const loadAll = useCallback(async () => {
    setLoadingUsers(true);
    setLoadingWorkspaces(true);
    try {
      const [u, w] = await Promise.all([
        adminApi.listUsers(),
        workspaceApi.list(),
      ]);
      setUsers(u);
      setWorkspaces(w);
    } catch (error) {
      Toast.error(error.message || "Failed to load admin data");
    } finally {
      setLoadingUsers(false);
      setLoadingWorkspaces(false);
    }
  }, []);

  useEffect(() => {
    document.title = "Admin Panel | drawDB";
    loadAll();
  }, [loadAll]);

  const handleCreateUser = async () => {
    setCreatingUser(true);
    try {
      await adminApi.createUser(newUser);
      Toast.success("User created");
      setShowCreateUser(false);
      setNewUser({ name: "", email: "", password: "", role: "user" });
      loadAll();
    } catch (error) {
      Toast.error(error.message || "Failed to create user");
    } finally {
      setCreatingUser(false);
    }
  };

  const handleUpdateUser = async (id, updates, message = "User updated") => {
    try {
      await adminApi.updateUser(id, updates);
      Toast.success(message);
      loadAll();
    } catch (error) {
      Toast.error(error.message || "Failed to update user");
    }
  };

  const handleDeleteUser = async (id) => {
    try {
      await adminApi.deleteUser(id);
      Toast.success("User deleted");
      loadAll();
    } catch (error) {
      Toast.error(error.message || "Failed to delete user");
    }
  };

  const handleSavePassword = async () => {
    if (!passwordTarget || newPassword.length < 8) {
      Toast.warning("Password must be at least 8 characters");
      return;
    }
    await handleUpdateUser(
      passwordTarget.id,
      { password: newPassword },
      "Password updated",
    );
    setPasswordTarget(null);
    setNewPassword("");
  };

  const handleSaveWorkspace = async () => {
    if (!wsForm.name.trim()) {
      Toast.warning("Workspace name is required");
      return;
    }
    try {
      if (wsModal?.id) {
        await workspaceApi.update(wsModal.id, wsForm);
        Toast.success("Workspace updated");
      } else {
        await workspaceApi.create(wsForm);
        Toast.success("Workspace created");
      }
      setWsModal(null);
      loadAll();
    } catch (error) {
      Toast.error(error.message || "Failed to save workspace");
    }
  };

  const handleDeleteWorkspace = async (id) => {
    try {
      await workspaceApi.delete(id);
      Toast.success("Workspace deleted");
      loadAll();
    } catch (error) {
      Toast.error(error.message || "Failed to delete workspace");
    }
  };

  const openMembers = async (ws) => {
    setMembersWs(ws);
    setSelectedUserId("");
    try {
      const list = await workspaceApi.listMembers(ws.id);
      setWsMembers(list);
    } catch (error) {
      Toast.error(error.message || "Failed to load members");
    }
  };

  const handleAddMember = async () => {
    if (!membersWs || !selectedUserId) return;
    try {
      const res = await workspaceApi.addMember(membersWs.id, {
        userId: selectedUserId,
      });
      setWsMembers(res.members || []);
      setSelectedUserId("");
      Toast.success("Member added");
      loadAll();
    } catch (error) {
      Toast.error(error.message || "Failed to add member");
    }
  };

  const handleRemoveMember = async (userId) => {
    if (!membersWs) return;
    try {
      await workspaceApi.removeMember(membersWs.id, userId);
      setWsMembers((prev) => prev.filter((m) => m.id !== userId));
      Toast.success("Member removed");
      loadAll();
    } catch (error) {
      Toast.error(error.message || "Failed to remove member");
    }
  };

  const nonMemberUsers = useMemo(() => {
    const ids = new Set(wsMembers.map((m) => m.id));
    return users.filter((u) => !ids.has(u.id));
  }, [users, wsMembers]);

  const userColumns = [
    {
      title: "User",
      dataIndex: "name",
      render: (_val, row) => (
        <div>
          <div className="font-medium">{row.name}</div>
          <div className="text-xs text-zinc-500">{row.email}</div>
        </div>
      ),
    },
    {
      title: "Role",
      dataIndex: "role",
      width: 140,
      render: (role, row) => (
        <Select
          size="small"
          value={role}
          style={{ width: 110 }}
          onChange={(nextRole) =>
            handleUpdateUser(row.id, { role: nextRole }, "Role updated")
          }
          optionList={[
            { value: "user", label: "User" },
            { value: "admin", label: "Admin" },
          ]}
        />
      ),
    },
    {
      title: "Provider",
      dataIndex: "authProvider",
      width: 110,
      render: (provider) => (
        <Tag
          size="small"
          color={
            provider === "oidc"
              ? "purple"
              : provider === "hybrid"
                ? "teal"
                : "grey"
          }
        >
          {provider}
        </Tag>
      ),
    },
    {
      title: "Workspaces",
      dataIndex: "workspaceCount",
      width: 110,
    },
    {
      title: "Active",
      dataIndex: "isActive",
      width: 90,
      render: (isActive, row) => (
        <Switch
          size="small"
          checked={isActive}
          onChange={(checked) =>
            handleUpdateUser(
              row.id,
              { isActive: checked },
              checked ? "User enabled" : "User disabled",
            )
          }
        />
      ),
    },
    {
      title: "Actions",
      width: 120,
      render: (_val, row) => (
        <div className="flex items-center gap-1">
          <Button
            size="small"
            theme="borderless"
            type="tertiary"
            icon={<IconKey />}
            title="Set password"
            onClick={() => {
              setPasswordTarget(row);
              setNewPassword("");
            }}
          />
          {row.id !== currentUser?.id && (
            <Popconfirm
              title="Delete user?"
              content={`Permanently delete ${row.email}?`}
              okText="Delete"
              okType="danger"
              onConfirm={() => handleDeleteUser(row.id)}
            >
              <Button
                size="small"
                theme="borderless"
                type="danger"
                icon={<IconDelete />}
                title="Delete user"
              />
            </Popconfirm>
          )}
        </div>
      ),
    },
  ];

  const workspaceColumns = [
    {
      title: "Workspace",
      dataIndex: "name",
      render: (_val, row) => (
        <div>
          <div className="font-medium">{row.name}</div>
          {row.description && (
            <div className="text-xs text-zinc-500">{row.description}</div>
          )}
        </div>
      ),
    },
    { title: "Slug", dataIndex: "slug", width: 160 },
    { title: "Members", dataIndex: "memberCount", width: 100 },
    { title: "Diagrams", dataIndex: "diagramCount", width: 100 },
    {
      title: "Actions",
      width: 220,
      render: (_val, row) => (
        <div className="flex items-center gap-2">
          <Button
            size="small"
            theme="light"
            icon={<IconUserGroup />}
            onClick={() => openMembers(row)}
          >
            Members
          </Button>
          <Button
            size="small"
            theme="borderless"
            type="tertiary"
            icon={<IconEdit />}
            onClick={() => {
              setWsModal(row);
              setWsForm({
                name: row.name,
                description: row.description || "",
              });
            }}
          />
          <Popconfirm
            title="Delete workspace?"
            content={`"${row.name}" and ALL its diagrams will be deleted.`}
            okText="Delete"
            okType="danger"
            onConfirm={() => handleDeleteWorkspace(row.id)}
          >
            <Button
              size="small"
              theme="borderless"
              type="danger"
              icon={<IconDelete />}
            />
          </Popconfirm>
        </div>
      ),
    },
  ];

  return (
    <AppShell workspaces={workspaces} onWorkspaceCreated={loadAll}>
      <div className="max-w-6xl mx-auto px-8 py-8">
        <h1 className="text-2xl font-bold tracking-tight mb-6">Admin Panel</h1>

        <Tabs type="line">
          <TabPane tab={`Users (${users.length})`} itemKey="users">
            <div className="flex justify-end mb-4 mt-2">
              <Button
                type="primary"
                theme="solid"
                icon={<IconPlus />}
                onClick={() => setShowCreateUser(true)}
              >
                Create User
              </Button>
            </div>
            <Table
              rowKey="id"
              columns={userColumns}
              dataSource={users}
              loading={loadingUsers}
              pagination={false}
            />
          </TabPane>

          <TabPane
            tab={`Workspaces (${workspaces.length})`}
            itemKey="workspaces"
          >
            <div className="flex justify-end mb-4 mt-2">
              <Button
                type="primary"
                theme="solid"
                icon={<IconPlus />}
                onClick={() => {
                  setWsModal({});
                  setWsForm({ name: "", description: "" });
                }}
              >
                Create Workspace
              </Button>
            </div>
            <Table
              rowKey="id"
              columns={workspaceColumns}
              dataSource={workspaces}
              loading={loadingWorkspaces}
              pagination={false}
            />
          </TabPane>
        </Tabs>
      </div>

      {/* Create User Modal */}
      <Modal
        title="Create User"
        visible={showCreateUser}
        onCancel={() => setShowCreateUser(false)}
        onOk={handleCreateUser}
        confirmLoading={creatingUser}
        okText="Create"
        centered
      >
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium mb-1">Name</label>
            <Input
              value={newUser.name}
              onChange={(v) => setNewUser((p) => ({ ...p, name: v }))}
              placeholder="Alice Smith"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Email</label>
            <Input
              type="email"
              value={newUser.email}
              onChange={(v) => setNewUser((p) => ({ ...p, email: v }))}
              placeholder="alice@company.com"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Password</label>
            <Input
              mode="password"
              value={newUser.password}
              onChange={(v) => setNewUser((p) => ({ ...p, password: v }))}
              placeholder="Minimum 8 characters"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Role</label>
            <Select
              value={newUser.role}
              onChange={(v) => setNewUser((p) => ({ ...p, role: v }))}
              style={{ width: "100%" }}
              optionList={[
                { value: "user", label: "User (assigned workspaces only)" },
                { value: "admin", label: "Admin (all workspaces & users)" },
              ]}
            />
          </div>
        </div>
      </Modal>

      {/* Reset Password Modal */}
      <Modal
        title={`Set Password — ${passwordTarget?.email || ""}`}
        visible={Boolean(passwordTarget)}
        onCancel={() => setPasswordTarget(null)}
        onOk={handleSavePassword}
        okText="Save Password"
        centered
      >
        <Input
          mode="password"
          placeholder="New password (min 8 chars)"
          value={newPassword}
          onChange={setNewPassword}
          onEnterPress={handleSavePassword}
        />
      </Modal>

      {/* Workspace Modal */}
      <Modal
        title={wsModal?.id ? "Edit Workspace" : "Create Workspace"}
        visible={Boolean(wsModal)}
        onCancel={() => setWsModal(null)}
        onOk={handleSaveWorkspace}
        okText="Save"
        centered
      >
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium mb-1">Name</label>
            <Input
              value={wsForm.name}
              onChange={(v) => setWsForm((p) => ({ ...p, name: v }))}
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">
              Description
            </label>
            <Input
              value={wsForm.description}
              onChange={(v) => setWsForm((p) => ({ ...p, description: v }))}
            />
          </div>
        </div>
      </Modal>

      {/* Members Modal */}
      <Modal
        title={`Members — ${membersWs?.name || ""}`}
        visible={Boolean(membersWs)}
        onCancel={() => setMembersWs(null)}
        footer={null}
        width={540}
        centered
      >
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <Select
              placeholder="Select user to add..."
              filter
              value={selectedUserId || undefined}
              onChange={setSelectedUserId}
              style={{ flex: 1 }}
              optionList={nonMemberUsers.map((u) => ({
                value: u.id,
                label: `${u.name} (${u.email})`,
              }))}
            />
            <Button
              type="primary"
              theme="solid"
              disabled={!selectedUserId}
              onClick={handleAddMember}
            >
              Add
            </Button>
          </div>
          <div className="divide-y divide-zinc-200 dark:divide-zinc-800 max-h-80 overflow-y-auto">
            {wsMembers.map((member) => (
              <div
                key={member.id}
                className="flex items-center justify-between py-2.5 gap-3"
              >
                <div>
                  <div className="text-sm font-medium flex items-center gap-2">
                    <span>{member.name}</span>
                    <Tag
                      size="small"
                      color={member.role === "admin" ? "blue" : "grey"}
                    >
                      {member.role}
                    </Tag>
                  </div>
                  <div className="text-xs text-zinc-500">{member.email}</div>
                </div>
                <Button
                  size="small"
                  type="danger"
                  theme="borderless"
                  icon={<IconDelete />}
                  onClick={() => handleRemoveMember(member.id)}
                />
              </div>
            ))}
          </div>
        </div>
      </Modal>
    </AppShell>
  );
}
