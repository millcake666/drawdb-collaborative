import { apiRequest } from "./client";

export const diagramApi = {
  async list({ workspaceId } = {}) {
    const query = workspaceId
      ? `?workspaceId=${encodeURIComponent(workspaceId)}`
      : "";
    const result = await apiRequest(`/api/diagrams${query}`);
    return result.diagrams;
  },
  get(id) {
    return apiRequest(`/api/diagrams/${encodeURIComponent(id)}`);
  },
  create({ id, workspaceId, name, document }) {
    return apiRequest("/api/diagrams", {
      method: "POST",
      body: JSON.stringify({ id, workspaceId, name, document }),
    });
  },
  update(id, { name, document, baseVersion }) {
    return apiRequest(`/api/diagrams/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify({ name, document, baseVersion }),
    });
  },
  delete(id) {
    return apiRequest(`/api/diagrams/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },
};
