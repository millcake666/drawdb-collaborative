import crypto from "node:crypto";
import { SignJWT, jwtVerify } from "jose";

export const ACCESS_COOKIE_NAME = "drawdb_access_token";
export const REFRESH_COOKIE_NAME = "drawdb_refresh_token";
export const OIDC_TX_COOKIE_NAME = "drawdb_oidc_tx";
export const API_KEY_PREFIX = "ddb_";

export const ALLOWED_API_KEY_SCOPES = [
  "diagrams:read",
  "diagrams:write",
  "workspaces:read",
];

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const API_KEY_KEYLEN = 32;

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto
    .scryptSync(String(password), salt, SCRYPT_KEYLEN, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
      maxmem: 32 * 1024 * 1024,
    })
    .toString("hex");
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== "string") return false;
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, expectedHex] = parts;
  const derived = crypto.scryptSync(String(password), salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: 32 * 1024 * 1024,
  });
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function hashApiKey(token, pepper) {
  return crypto
    .scryptSync(String(token), String(pepper), API_KEY_KEYLEN, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
      maxmem: 32 * 1024 * 1024,
    })
    .toString("hex");
}

export function generateApiKey(pepper) {
  const keyId = crypto.randomBytes(12).toString("base64url");
  const secret = crypto.randomBytes(32).toString("base64url");
  const token = `${API_KEY_PREFIX}${keyId}_${secret}`;
  return {
    token,
    keyId,
    prefix: token.slice(0, 14),
    tokenHash: hashApiKey(token, pepper),
  };
}

export function isApiKeyToken(token) {
  return typeof token === "string" && token.startsWith(API_KEY_PREFIX);
}

export function extractApiKeyId(token) {
  if (!isApiKeyToken(token)) return null;
  const withoutPrefix = token.slice(API_KEY_PREFIX.length);
  const sep = withoutPrefix[16] === "_" ? 16 : withoutPrefix.indexOf("_");
  if (sep <= 0) return null;
  const keyId = withoutPrefix.slice(0, sep);
  return /^[A-Za-z0-9_-]{8,64}$/.test(keyId) ? keyId : null;
}

export function verifyApiKeyHash(token, storedHash, pepper) {
  const computed = Buffer.from(hashApiKey(token, pepper), "hex");
  const stored = Buffer.from(String(storedHash || ""), "hex");
  if (computed.length !== stored.length) return false;
  return crypto.timingSafeEqual(computed, stored);
}

function getSecretBytes(secret) {
  return new TextEncoder().encode(secret);
}

export async function signAccessToken(user, config) {
  return new SignJWT({
    email: user.email,
    role: user.role,
    type: "access",
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime(config.accessTokenTtl)
    .sign(getSecretBytes(config.jwtSecret));
}

export async function signRefreshToken(user, config) {
  return new SignJWT({
    type: "refresh",
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime(config.refreshTokenTtl)
    .sign(getSecretBytes(config.jwtSecret));
}

export async function verifyJwtToken(token, config, expectedType = "access") {
  const { payload } = await jwtVerify(token, getSecretBytes(config.jwtSecret), {
    algorithms: ["HS256"],
  });
  if (payload.type !== expectedType || typeof payload.sub !== "string") {
    throw new Error("Invalid token type");
  }
  return payload;
}

export async function signOidcTx(txData, config) {
  return new SignJWT(txData)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(getSecretBytes(config.jwtSecret));
}

export async function verifyOidcTx(token, config) {
  const { payload } = await jwtVerify(token, getSecretBytes(config.jwtSecret), {
    algorithms: ["HS256"],
  });
  return payload;
}

export function resolveCookieSecure(req, config) {
  if (config.cookieSecure === true) return true;
  if (config.cookieSecure === false) return false;
  const proto = String(req?.headers?.["x-forwarded-proto"] || "")
    .split(",")[0]
    .trim()
    .toLowerCase();
  if (proto === "https") return true;
  return Boolean(req?.secure);
}

export function setAccessCookie(req, res, accessToken, config) {
  res.cookie(ACCESS_COOKIE_NAME, accessToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: resolveCookieSecure(req, config),
    path: "/",
    maxAge: config.accessTokenMaxAgeMs,
  });
}

export function setAuthCookies(req, res, { accessToken, refreshToken }, config) {
  const secure = resolveCookieSecure(req, config);
  res.cookie(ACCESS_COOKIE_NAME, accessToken, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: config.accessTokenMaxAgeMs,
  });
  res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/api/auth",
    maxAge: config.refreshTokenMaxAgeMs,
  });
}

export function clearAuthCookies(req, res, config) {
  const secure = resolveCookieSecure(req, config);
  res.clearCookie(ACCESS_COOKIE_NAME, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
  });
  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/api/auth",
  });
}

export function parseCookieHeader(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== "string") return cookies;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawValue = part.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(rawValue);
    } catch {
      cookies[key] = rawValue;
    }
  }
  return cookies;
}

function extractBearerToken(authorizationHeader) {
  if (!authorizationHeader || typeof authorizationHeader !== "string") {
    return null;
  }
  const match = authorizationHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export async function authenticateApiKeyToken(token, store, config) {
  const keyId = extractApiKeyId(token);
  if (!keyId) return null;
  const row = await store.getApiKeyByKeyId(keyId);
  if (!row || row.revoked_at || !row.user_is_active) return null;
  if (!verifyApiKeyHash(token, row.token_hash, config.apiKeyPepper)) {
    return null;
  }
  await store.touchApiKeyLastUsed(row.id);
  const scopes = String(row.scopes || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    authType: "api_key",
    apiKeyId: row.id,
    scopes,
    user: {
      id: row.user_id,
      email: row.user_email,
      name: row.user_name,
      role: row.user_role,
      auth_provider: row.user_auth_provider,
      is_active: row.user_is_active,
      created_at: row.user_created_at,
      updated_at: row.user_updated_at,
    },
  };
}

export async function authenticateRequest(req, store, config) {
  const bearer = extractBearerToken(req.headers.authorization);
  if (bearer && isApiKeyToken(bearer)) {
    return authenticateApiKeyToken(bearer, store, config);
  }

  const cookieToken = req.cookies?.[ACCESS_COOKIE_NAME] || null;
  const jwtToken = bearer || cookieToken;
  if (!jwtToken) return null;

  try {
    const payload = await verifyJwtToken(jwtToken, config, "access");
    const user = await store.getUserById(payload.sub);
    if (!user || !user.is_active) return null;
    return {
      authType: "jwt",
      scopes: ["*"],
      user,
    };
  } catch {
    return null;
  }
}

export async function authenticateWebSocketUpgrade(request, store, config) {
  const bearer = extractBearerToken(request.headers.authorization);
  if (bearer && isApiKeyToken(bearer)) {
    return authenticateApiKeyToken(bearer, store, config);
  }

  const cookies = parseCookieHeader(request.headers.cookie);
  const jwtToken = bearer || cookies[ACCESS_COOKIE_NAME] || null;
  if (!jwtToken) return null;

  try {
    const payload = await verifyJwtToken(jwtToken, config, "access");
    const user = await store.getUserById(payload.sub);
    if (!user || !user.is_active) return null;
    return {
      authType: "jwt",
      scopes: ["*"],
      user,
    };
  } catch {
    return null;
  }
}

export function createAuthMiddleware(store, config) {
  const requireAuth = async (req, res, next) => {
    try {
      const auth = await authenticateRequest(req, store, config);
      if (!auth) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }
      req.user = auth.user;
      req.authType = auth.authType;
      req.authScopes = auth.scopes;
      next();
    } catch (error) {
      next(error);
    }
  };

  const requireAdmin = (req, res, next) => {
    if (!req.user || req.user.role !== "admin") {
      res.status(403).json({ error: "Administrator privileges required" });
      return;
    }
    next();
  };

  const requireScope = (scope) => (req, res, next) => {
    if (req.authType !== "api_key") {
      next();
      return;
    }
    if (req.authScopes?.includes("*") || req.authScopes?.includes(scope)) {
      next();
      return;
    }
    res.status(403).json({ error: `Missing required API key scope: ${scope}` });
  };

  return { requireAuth, requireAdmin, requireScope };
}
