import { apiRequest } from "./client";

export const workspaceApi = {
  async list() {
    const result = await apiRequest("/api/workspaces");
    return result.workspaces;
  },
  get(workspaceId) {
    return apiRequest(`/api/workspaces/${encodeURIComponent(workspaceId)}`);
  },
  create({ name, description }) {
    return apiRequest("/api/workspaces", {
      method: "POST",
      body: JSON.stringify({ name, description }),
    });
  },
  update(workspaceId, { name, description }) {
    return apiRequest(`/api/workspaces/${encodeURIComponent(workspaceId)}`, {
      method: "PATCH",
      body: JSON.stringify({ name, description }),
    });
  },
  delete(workspaceId) {
    return apiRequest(`/api/workspaces/${encodeURIComponent(workspaceId)}`, {
      method: "DELETE",
    });
  },
  async listMembers(workspaceId) {
    const result = await apiRequest(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/members`,
    );
    return result.members;
  },
  addMember(workspaceId, { userId, email }) {
    return apiRequest(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/members`,
      {
        method: "POST",
        body: JSON.stringify({ userId, email }),
      },
    );
  },
  removeMember(workspaceId, userId) {
    return apiRequest(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}`,
      { method: "DELETE" },
    );
  },
};
