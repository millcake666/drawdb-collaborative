import crypto from "node:crypto";

/* global process */

function parseBool(value, defaultValue = false) {
  if (value === undefined || value === null || value === "") {
    return defaultValue;
  }
  return ["1", "true", "yes", "on"].includes(String(value).trim().toLowerCase());
}

function parseList(value) {
  if (!value) return [];
  return String(value)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function stripTrailingSlashes(value) {
  return String(value || "").replace(/\/+$/, "");
}

export function loadConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV || "development";
  const isProduction = nodeEnv === "production";
  const appUrl = stripTrailingSlashes(
    env.APP_URL || env.FRONTEND_URL || "http://localhost:3000",
  );

  let jwtSecret = env.JWT_SECRET?.trim() || "";
  if (!jwtSecret) {
    jwtSecret = crypto.randomBytes(32).toString("hex");
    if (isProduction) {
      console.warn(
        "[config] JWT_SECRET is not set; generated an ephemeral secret. Set JWT_SECRET for persistent sessions across restarts.",
      );
    }
  }

  const oidcIssuerUrl = stripTrailingSlashes(env.OIDC_ISSUER_URL || "");
  const oidcDiscoveryUrl = stripTrailingSlashes(
    env.OIDC_DISCOVERY_URL || oidcIssuerUrl,
  );
  const oidcClientId = (env.OIDC_CLIENT_ID || "").trim();
  const oidcConfigured = Boolean(oidcIssuerUrl && oidcClientId);
  const oidcEnabled =
    env.OIDC_ENABLED !== undefined && env.OIDC_ENABLED !== ""
      ? parseBool(env.OIDC_ENABLED, false) && oidcConfigured
      : oidcConfigured;

  const cookieSecureRaw = (env.COOKIE_SECURE || "false").trim().toLowerCase();
  const cookieSecure =
    cookieSecureRaw === "auto"
      ? "auto"
      : parseBool(cookieSecureRaw, false);

  return {
    nodeEnv,
    isProduction,
    port: Number.parseInt(env.PORT || "3000", 10),
    databaseUrl:
      env.DATABASE_URL || "postgresql://drawdb:drawdb@localhost:5432/drawdb",
    appUrl,
    trustProxy: parseBool(env.TRUST_PROXY, true),
    cookieSecure,
    jwtSecret,
    apiKeyPepper: env.API_KEY_PEPPER?.trim() || jwtSecret,
    accessTokenTtl: env.JWT_ACCESS_TTL || "1h",
    refreshTokenTtl: env.JWT_REFRESH_TTL || "7d",
    accessTokenMaxAgeMs: 60 * 60 * 1000,
    refreshTokenMaxAgeMs: 7 * 24 * 60 * 60 * 1000,
    bootstrapAdmin: {
      email: (env.BOOTSTRAP_ADMIN_EMAIL || "").trim().toLowerCase(),
      password: env.BOOTSTRAP_ADMIN_PASSWORD || "",
      name: (env.BOOTSTRAP_ADMIN_NAME || "Admin").trim() || "Admin",
    },
    oidc: {
      enabled: oidcEnabled,
      providerName: (env.OIDC_PROVIDER_NAME || "Keycloak").trim() || "Keycloak",
      issuerUrl: oidcIssuerUrl,
      discoveryUrl: oidcDiscoveryUrl,
      clientId: oidcClientId,
      clientSecret: env.OIDC_CLIENT_SECRET || "",
      redirectUri:
        (env.OIDC_REDIRECT_URI || "").trim() ||
        `${appUrl}/api/auth/oidc/callback`,
      scopes: (env.OIDC_SCOPES || "openid profile email").trim(),
      adminGroups: parseList(env.OIDC_ADMIN_GROUPS),
      groupsClaim: (env.OIDC_GROUPS_CLAIM || "groups").trim() || "groups",
      autoProvision: parseBool(env.OIDC_AUTO_PROVISION, true),
      syncRoles: parseBool(env.OIDC_SYNC_ROLES, false),
    },
  };
}
