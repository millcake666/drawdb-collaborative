import { apiRequest } from "./client";

export const authApi = {
  getConfig() {
    return apiRequest("/api/auth/config", {}, { retryOn401: false });
  },
  me() {
    return apiRequest("/api/auth/me");
  },
  getPreferences() {
    return apiRequest("/api/auth/preferences");
  },
  updatePreferences(preferences) {
    return apiRequest("/api/auth/preferences", {
      method: "PATCH",
      body: JSON.stringify(preferences),
    });
  },
  setup({ name, email, password }) {
    return apiRequest(
      "/api/auth/setup",
      {
        method: "POST",
        body: JSON.stringify({ name, email, password }),
      },
      { retryOn401: false },
    );
  },
  login({ email, password }) {
    return apiRequest(
      "/api/auth/login",
      {
        method: "POST",
        body: JSON.stringify({ email, password }),
      },
      { retryOn401: false },
    );
  },
  logout() {
    return apiRequest("/api/auth/logout", { method: "POST" }, { retryOn401: false });
  },
  changePassword({ currentPassword, newPassword }) {
    return apiRequest("/api/auth/change-password", {
      method: "POST",
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  },
  listApiKeys() {
    return apiRequest("/api/auth/api-keys");
  },
  createApiKey({ name, scopes }) {
    return apiRequest("/api/auth/api-keys", {
      method: "POST",
      body: JSON.stringify({ name, scopes }),
    });
  },
  revokeApiKey(id) {
    return apiRequest(`/api/auth/api-keys/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },
};
