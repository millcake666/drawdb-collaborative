import { apiRequest } from "./client";

export const adminApi = {
  async listUsers() {
    const result = await apiRequest("/api/admin/users");
    return result.users;
  },
  createUser({ name, email, password, role }) {
    return apiRequest("/api/admin/users", {
      method: "POST",
      body: JSON.stringify({ name, email, password, role }),
    });
  },
  updateUser(id, updates) {
    return apiRequest(`/api/admin/users/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(updates),
    });
  },
  deleteUser(id) {
    return apiRequest(`/api/admin/users/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },
};
