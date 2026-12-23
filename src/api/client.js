const JSON_HEADERS = { "Content-Type": "application/json" };

let refreshPromise = null;

async function refreshSession() {
  if (!refreshPromise) {
    refreshPromise = fetch("/api/auth/refresh", {
      method: "POST",
      credentials: "include",
    })
      .then((res) => res.ok)
      .catch(() => false)
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
}

export async function apiRequest(url, options = {}, { retryOn401 = true } = {}) {
  const method = options.method || "GET";
  const headers = {
    ...(options.body ? JSON_HEADERS : {}),
    ...(options.headers || {}),
  };

  const response = await fetch(url, {
    ...options,
    method,
    headers,
    credentials: "include",
  });

  if (
    response.status === 401 &&
    retryOn401 &&
    !url.startsWith("/api/auth/login") &&
    !url.startsWith("/api/auth/refresh") &&
    !url.startsWith("/api/auth/setup") &&
    !url.startsWith("/api/auth/config")
  ) {
    const refreshed = await refreshSession();
    if (refreshed) {
      return apiRequest(url, options, { retryOn401: false });
    }
  }

  if (response.status === 204) return null;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(
      body.error || `Request failed (${response.status})`,
    );
    error.status = response.status;
    error.diagram = body.diagram;
    error.body = body;
    throw error;
  }
  return body;
}
