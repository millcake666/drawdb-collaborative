import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Button,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Select,
  Spin,
  Tag,
  Toast,
} from "@douyinfe/semi-ui";
import {
  IconDelete,
  IconEdit,
  IconLink,
  IconPlus,
  IconSearch,
  IconUserGroup,
} from "@douyinfe/semi-icons";
import AppShell from "../components/AppShell";
import { useAuth } from "../context/AuthContext";
import { useSettings } from "../hooks";
import { workspaceApi } from "../api/workspaces";
import { diagramApi } from "../api/diagrams";
import { adminApi } from "../api/admin";
import { DB } from "../data/constants";
import { databases } from "../data/databases";

function formatDate(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

export default function DashboardPage() {
  const { workspaceId: routeWorkspaceId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { settings } = useSettings();
  const isDark = settings.mode === "dark";

  const [workspaces, setWorkspaces] = useState([]);
  const [activeWorkspace, setActiveWorkspace] = useState(null);
  const [diagrams, setDiagrams] = useState([]);
  const [members, setMembers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [search, setSearch] = useState("");

  // Create diagram modal
  const [showNewDiagram, setShowNewDiagram] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDb, setNewDb] = useState(DB.POSTGRES);
  const [creatingDiagram, setCreatingDiagram] = useState(false);

  // Rename diagram modal
  const [renameTarget, setRenameTarget] = useState(null);
  const [renameValue, setRenameValue] = useState("");

  // Manage members modal (admin)
  const [showMembersModal, setShowMembersModal] = useState(false);
  const [allUsers, setAllUsers] = useState([]);
  const [selectedUserId, setSelectedUserId] = useState("");
  const [addingMember, setAddingMember] = useState(false);

  const loadWorkspaces = useCallback(async () => {
    setLoading(true);
    try {
      const list = await workspaceApi.list();
      setWorkspaces(list);
      return list;
    } catch (error) {
      Toast.error(error.message || "Failed to load workspaces");
      return [];
    } finally {
      setLoading(false);
    }
  }, []);

  const loadWorkspaceDetail = useCallback(async (wsId) => {
    if (!wsId) {
      setActiveWorkspace(null);
      setDiagrams([]);
      setMembers([]);
      return;
    }
    setDetailLoading(true);
    try {
      const data = await workspaceApi.get(wsId);
      setActiveWorkspace(data.workspace);
      setDiagrams(data.diagrams || []);
      setMembers(data.members || []);
    } catch (error) {
      Toast.error(error.message || "Failed to load workspace");
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    document.title = "Workspaces | drawDB";
    loadWorkspaces().then((list) => {
      if (list.length === 0) return;
      if (!routeWorkspaceId) {
        navigate(`/workspaces/${list[0].id}`, { replace: true });
      }
    });
  }, [loadWorkspaces, routeWorkspaceId, navigate]);

  useEffect(() => {
    if (routeWorkspaceId) {
      loadWorkspaceDetail(routeWorkspaceId);
    } else if (workspaces.length > 0) {
      loadWorkspaceDetail(workspaces[0].id);
    }
  }, [routeWorkspaceId, workspaces.length, loadWorkspaceDetail]);

  const filteredDiagrams = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return diagrams;
    return diagrams.filter(
      (d) =>
        d.name.toLowerCase().includes(q) ||
        String(d.database_type || "").toLowerCase().includes(q),
    );
  }, [diagrams, search]);

  const handleWorkspaceCreated = async (ws) => {
    await loadWorkspaces();
    navigate(`/workspaces/${ws.id}`);
  };

  const handleCreateDiagram = async () => {
    if (!activeWorkspace) return;
    const name = newName.trim() || "Untitled Diagram";
    setCreatingDiagram(true);
    try {
      const created = await diagramApi.create({
        workspaceId: activeWorkspace.id,
        name,
        document: {
          database: newDb,
          tables: [],
          references: [],
          notes: [],
          areas: [],
          pan: { x: 0, y: 0 },
          zoom: 1,
          ...(databases[newDb]?.hasEnums ? { enums: [] } : {}),
          ...(databases[newDb]?.hasTypes ? { types: [] } : {}),
        },
      });
      setShowNewDiagram(false);
      setNewName("");
      navigate(`/diagrams/${created.id}`);
    } catch (error) {
      Toast.error(error.message || "Failed to create diagram");
    } finally {
      setCreatingDiagram(false);
    }
  };

  const handleDeleteDiagram = async (diagram) => {
    try {
      await diagramApi.delete(diagram.id);
      Toast.success(`Deleted "${diagram.name}"`);
      await Promise.all([
        loadWorkspaceDetail(activeWorkspace.id),
        loadWorkspaces(),
      ]);
    } catch (error) {
      Toast.error(error.message || "Failed to delete diagram");
    }
  };

  const handleRenameSubmit = async () => {
    if (!renameTarget || !renameValue.trim()) return;
    try {
      const full = await diagramApi.get(renameTarget.id);
      await diagramApi.update(renameTarget.id, {
        name: renameValue.trim(),
        document: full.document,
        baseVersion: full.version,
      });
      Toast.success("Diagram renamed");
      setRenameTarget(null);
      loadWorkspaceDetail(activeWorkspace.id);
    } catch (error) {
      Toast.error(error.message || "Failed to rename diagram");
    }
  };

  const handleCopyLink = async (diagramId) => {
    const url = `${window.location.origin}/diagrams/${diagramId}`;
    try {
      await navigator.clipboard.writeText(url);
      Toast.success("Diagram link copied");
    } catch {
      Toast.info(url);
    }
  };

  const openMembersModal = async () => {
    setShowMembersModal(true);
    if (user?.role === "admin") {
      try {
        const users = await adminApi.listUsers();
        setAllUsers(users);
      } catch (error) {
        Toast.error(error.message || "Failed to load users");
      }
    }
  };

  const availableUsersToAdd = useMemo(() => {
    const existingIds = new Set(members.map((m) => m.id));
    return allUsers.filter((u) => !existingIds.has(u.id));
  }, [allUsers, members]);

  const handleAddMember = async () => {
    if (!selectedUserId || !activeWorkspace) return;
    setAddingMember(true);
    try {
      const res = await workspaceApi.addMember(activeWorkspace.id, {
        userId: selectedUserId,
      });
      setMembers(res.members || []);
      setSelectedUserId("");
      Toast.success("Member added");
      loadWorkspaces();
    } catch (error) {
      Toast.error(error.message || "Failed to add member");
    } finally {
      setAddingMember(false);
    }
  };

  const handleRemoveMember = async (memberId) => {
    if (!activeWorkspace) return;
    try {
      await workspaceApi.removeMember(activeWorkspace.id, memberId);
      setMembers((prev) => prev.filter((m) => m.id !== memberId));
      Toast.success("Member removed");
      loadWorkspaces();
    } catch (error) {
      Toast.error(error.message || "Failed to remove member");
    }
  };

  return (
    <AppShell
      workspaces={workspaces}
      activeWorkspaceId={activeWorkspace?.id ?? routeWorkspaceId}
      onWorkspaceCreated={handleWorkspaceCreated}
    >
      <div className="max-w-6xl mx-auto px-8 py-8">
        {loading ? (
          <div className="flex justify-center py-20">
            <Spin size="large" />
          </div>
        ) : !activeWorkspace ? (
          <div className="py-24 flex flex-col items-center text-center">
            <Empty
              title="No workspaces available"
              description={
                user?.role === "admin"
                  ? "Create a workspace from the sidebar to start organizing diagrams."
                  : "Ask an administrator to add your account to a workspace."
              }
            />
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
              <div>
                <h1 className="text-2xl font-bold tracking-tight">
                  {activeWorkspace.name}
                </h1>
                {activeWorkspace.description && (
                  <p className="text-sm text-zinc-500 mt-1">
                    {activeWorkspace.description}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  theme="light"
                  icon={<IconUserGroup />}
                  onClick={openMembersModal}
                >
                  Members ({members.length})
                </Button>
                <Button
                  type="primary"
                  theme="solid"
                  icon={<IconPlus />}
                  onClick={() => {
                    setNewName("");
                    setNewDb(DB.POSTGRES);
                    setShowNewDiagram(true);
                  }}
                >
                  New Diagram
                </Button>
              </div>
            </div>

            <div className="mb-6 flex items-center gap-3">
              <Input
                prefix={<IconSearch />}
                placeholder="Search diagrams in this workspace..."
                value={search}
                onChange={setSearch}
                showClear
                className="max-w-md"
              />
            </div>

            {detailLoading ? (
              <div className="flex justify-center py-16">
                <Spin />
              </div>
            ) : filteredDiagrams.length === 0 ? (
              <div
                className={`rounded-xl border border-dashed py-16 text-center ${
                  isDark ? "border-zinc-800" : "border-zinc-300"
                }`}
              >
                <p className="text-zinc-500 mb-4">
                  {search
                    ? "No diagrams match your search."
                    : "No diagrams in this workspace yet."}
                </p>
                {!search && (
                  <Button
                    type="primary"
                    theme="solid"
                    icon={<IconPlus />}
                    onClick={() => setShowNewDiagram(true)}
                  >
                    Create your first diagram
                  </Button>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {filteredDiagrams.map((diagram) => {
                  const dbMeta =
                    databases[diagram.database_type] || databases[DB.POSTGRES];
                  return (
                    <div
                      key={diagram.id}
                      onClick={() => navigate(`/diagrams/${diagram.id}`)}
                      className={`group rounded-xl border p-5 cursor-pointer transition-all hover:shadow-md ${
                        isDark
                          ? "bg-zinc-900 border-zinc-800 hover:border-sky-700"
                          : "bg-white border-zinc-200 hover:border-sky-400"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2 mb-3">
                        <div className="min-w-0">
                          <h3 className="font-semibold text-base truncate">
                            {diagram.name}
                          </h3>
                          <div className="flex items-center gap-2 mt-1.5">
                            <Tag size="small" color="blue">
                              {dbMeta?.name || diagram.database_type}
                            </Tag>
                            <Tag size="small" color="grey">
                              v{diagram.version}
                            </Tag>
                          </div>
                        </div>
                        <div
                          className="flex items-center gap-1 opacity-75 group-hover:opacity-100"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <Button
                            size="small"
                            theme="borderless"
                            type="tertiary"
                            icon={<IconLink />}
                            title="Copy link"
                            onClick={() => handleCopyLink(diagram.id)}
                          />
                          <Button
                            size="small"
                            theme="borderless"
                            type="tertiary"
                            icon={<IconEdit />}
                            title="Rename"
                            onClick={() => {
                              setRenameTarget(diagram);
                              setRenameValue(diagram.name);
                            }}
                          />
                          <Popconfirm
                            title="Delete diagram?"
                            content={`"${diagram.name}" will be permanently deleted.`}
                            okText="Delete"
                            okType="danger"
                            onConfirm={() => handleDeleteDiagram(diagram)}
                          >
                            <Button
                              size="small"
                              theme="borderless"
                              type="danger"
                              icon={<IconDelete />}
                              title="Delete"
                            />
                          </Popconfirm>
                        </div>
                      </div>
                      <div className="text-xs text-zinc-500 space-y-0.5 pt-2 border-t border-zinc-200 dark:border-zinc-800">
                        <div>Updated: {formatDate(diagram.updated_at)}</div>
                        {diagram.updated_by_name && (
                          <div>By: {diagram.updated_by_name}</div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      {/* Create Diagram Modal */}
      <Modal
        title="New Diagram"
        visible={showNewDiagram}
        onCancel={() => setShowNewDiagram(false)}
        onOk={handleCreateDiagram}
        okText="Create & Open"
        confirmLoading={creatingDiagram}
        centered
      >
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium mb-1">
              Diagram name
            </label>
            <Input
              placeholder="e.g. Orders Service Schema"
              value={newName}
              onChange={setNewName}
              onEnterPress={handleCreateDiagram}
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">
              Database engine
            </label>
            <Select
              value={newDb}
              onChange={setNewDb}
              style={{ width: "100%" }}
              optionList={Object.values(DB).map((value) => ({
                value,
                label: databases[value]?.name || value,
              }))}
            />
          </div>
        </div>
      </Modal>

      {/* Rename Diagram Modal */}
      <Modal
        title="Rename Diagram"
        visible={Boolean(renameTarget)}
        onCancel={() => setRenameTarget(null)}
        onOk={handleRenameSubmit}
        okText="Save"
        centered
      >
        <Input
          value={renameValue}
          onChange={setRenameValue}
          onEnterPress={handleRenameSubmit}
        />
      </Modal>

      {/* Members Modal */}
      <Modal
        title={`Members — ${activeWorkspace?.name || ""}`}
        visible={showMembersModal}
        onCancel={() => setShowMembersModal(false)}
        footer={null}
        width={540}
        centered
      >
        <div className="space-y-4">
          {user?.role === "admin" && (
            <div className="flex items-center gap-2">
              <Select
                placeholder="Select user to add..."
                filter
                value={selectedUserId || undefined}
                onChange={setSelectedUserId}
                style={{ flex: 1 }}
                optionList={availableUsersToAdd.map((u) => ({
                  value: u.id,
                  label: `${u.name} (${u.email})`,
                }))}
              />
              <Button
                type="primary"
                theme="solid"
                disabled={!selectedUserId}
                loading={addingMember}
                onClick={handleAddMember}
              >
                Add
              </Button>
            </div>
          )}

          <div className="divide-y divide-zinc-200 dark:divide-zinc-800 max-h-80 overflow-y-auto">
            {members.length === 0 ? (
              <div className="py-6 text-center text-sm text-zinc-500">
                No explicit members yet. Admins always have access.
              </div>
            ) : (
              members.map((member) => (
                <div
                  key={member.id}
                  className="flex items-center justify-between py-2.5 gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium flex items-center gap-2">
                      <span className="truncate">{member.name}</span>
                      <Tag
                        size="small"
                        color={member.role === "admin" ? "blue" : "grey"}
                      >
                        {member.role}
                      </Tag>
                    </div>
                    <div className="text-xs text-zinc-500 truncate">
                      {member.email}
                    </div>
                  </div>
                  {user?.role === "admin" && (
                    <Popconfirm
                      title="Remove member?"
                      content={`${member.name} will lose access to this workspace.`}
                      okText="Remove"
                      okType="danger"
                      onConfirm={() => handleRemoveMember(member.id)}
                    >
                      <Button
                        size="small"
                        type="danger"
                        theme="borderless"
                        icon={<IconDelete />}
                      />
                    </Popconfirm>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </Modal>
    </AppShell>
  );
}
