import crypto from "node:crypto";
import express from "express";
import { createRemoteJWKSet, jwtVerify } from "jose";
import {
  OIDC_TX_COOKIE_NAME,
  resolveCookieSecure,
  signOidcTx,
  verifyOidcTx,
} from "./auth.js";

function normalizeIssuer(url) {
  return String(url || "").replace(/\/+$/, "");
}

function toBase64Url(buffer) {
  return buffer
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function generatePkcePair() {
  const codeVerifier = toBase64Url(crypto.randomBytes(32));
  const codeChallenge = toBase64Url(
    crypto.createHash("sha256").update(codeVerifier).digest(),
  );
  return { codeVerifier, codeChallenge };
}

function extractGroups(claims, groupsClaim) {
  const collected = new Set();
  const addGroup = (value) => {
    if (typeof value !== "string") return;
    const trimmed = value.trim().replace(/^\/+/, "");
    if (trimmed) collected.add(trimmed);
  };

  const customClaim = claims?.[groupsClaim];
  if (Array.isArray(customClaim)) {
    customClaim.forEach(addGroup);
  } else if (typeof customClaim === "string") {
    addGroup(customClaim);
  }

  if (Array.isArray(claims?.groups)) {
    claims.groups.forEach(addGroup);
  }

  const realmRoles = claims?.realm_access?.roles;
  if (Array.isArray(realmRoles)) {
    realmRoles.forEach(addGroup);
  }

  return [...collected];
}

function isAdminByGroups(groups, adminGroups) {
  if (!adminGroups || adminGroups.length === 0) return false;
  const normalizedAdmin = new Set(
    adminGroups.map((g) => g.trim().replace(/^\/+/, "").toLowerCase()),
  );
  return groups.some((g) => normalizedAdmin.has(g.toLowerCase()));
}

function rewriteOriginForBrowser(endpointUrl, discoveryUrl, issuerUrl) {
  if (!discoveryUrl || !issuerUrl || discoveryUrl === issuerUrl) {
    return endpointUrl;
  }
  try {
    const endpoint = new URL(endpointUrl);
    const discovery = new URL(discoveryUrl);
    const issuer = new URL(issuerUrl);
    if (endpoint.origin === discovery.origin) {
      endpoint.protocol = issuer.protocol;
      endpoint.host = issuer.host;
      return endpoint.toString();
    }
  } catch {
    return endpointUrl;
  }
  return endpointUrl;
}

export function createOidcRouter({ store, config, issueSession }) {
  const router = express.Router();
  let discoveryCache = null;
  let jwksCache = null;

  async function getDiscovery() {
    if (discoveryCache && Date.now() < discoveryCache.expiresAt) {
      return discoveryCache.data;
    }
    const base = normalizeIssuer(
      config.oidc.discoveryUrl || config.oidc.issuerUrl,
    );
    const wellKnownUrl = `${base}/.well-known/openid-configuration`;
    const response = await fetch(wellKnownUrl, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      throw new Error(
        `OIDC discovery failed (${response.status}) at ${wellKnownUrl}`,
      );
    }
    const data = await response.json();
    discoveryCache = {
      data,
      expiresAt: Date.now() + 5 * 60 * 1000,
    };
    return data;
  }

  function getJwks(jwksUri) {
    if (!jwksCache || jwksCache.uri !== jwksUri) {
      jwksCache = {
        uri: jwksUri,
        resolver: createRemoteJWKSet(new URL(jwksUri)),
      };
    }
    return jwksCache.resolver;
  }

  function redirectWithError(res, message) {
    const params = new URLSearchParams({ error: message });
    res.redirect(302, `/login?${params.toString()}`);
  }

  router.get("/login", async (req, res) => {
    if (!config.oidc.enabled) {
      redirectWithError(res, "OIDC login is not configured");
      return;
    }
    try {
      const discovery = await getDiscovery();
      const { codeVerifier, codeChallenge } = generatePkcePair();
      const state = toBase64Url(crypto.randomBytes(24));
      const nonce = toBase64Url(crypto.randomBytes(24));

      const rawReturnTo =
        typeof req.query.next === "string" && req.query.next.startsWith("/")
          ? req.query.next
          : "/";
      const returnTo = rawReturnTo.startsWith("//") ? "/" : rawReturnTo;

      const txToken = await signOidcTx(
        { state, nonce, codeVerifier, returnTo },
        config,
      );
      res.cookie(OIDC_TX_COOKIE_NAME, txToken, {
        httpOnly: true,
        sameSite: "lax",
        secure: resolveCookieSecure(req, config),
        path: "/api/auth/oidc",
        maxAge: 10 * 60 * 1000,
      });

      const authEndpoint = rewriteOriginForBrowser(
        discovery.authorization_endpoint,
        config.oidc.discoveryUrl,
        config.oidc.issuerUrl,
      );
      const url = new URL(authEndpoint);
      url.searchParams.set("client_id", config.oidc.clientId);
      url.searchParams.set("redirect_uri", config.oidc.redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", config.oidc.scopes);
      url.searchParams.set("state", state);
      url.searchParams.set("nonce", nonce);
      url.searchParams.set("code_challenge", codeChallenge);
      url.searchParams.set("code_challenge_method", "S256");

      res.redirect(302, url.toString());
    } catch (error) {
      console.error("[oidc] login error:", error.message);
      redirectWithError(res, "Failed to initiate SSO login");
    }
  });

  router.get("/callback", async (req, res) => {
    const clearTxCookie = () => {
      res.clearCookie(OIDC_TX_COOKIE_NAME, {
        httpOnly: true,
        sameSite: "lax",
        secure: resolveCookieSecure(req, config),
        path: "/api/auth/oidc",
      });
    };

    if (!config.oidc.enabled) {
      clearTxCookie();
      redirectWithError(res, "OIDC login is not configured");
      return;
    }

    if (typeof req.query.error === "string") {
      clearTxCookie();
      const description =
        typeof req.query.error_description === "string"
          ? req.query.error_description
          : req.query.error;
      redirectWithError(res, `SSO error: ${description}`);
      return;
    }

    const code = typeof req.query.code === "string" ? req.query.code : "";
    const returnedState =
      typeof req.query.state === "string" ? req.query.state : "";
    const txToken = req.cookies?.[OIDC_TX_COOKIE_NAME];

    clearTxCookie();

    if (!code || !returnedState || !txToken) {
      redirectWithError(res, "Invalid SSO callback state");
      return;
    }

    let tx;
    try {
      tx = await verifyOidcTx(txToken, config);
    } catch {
      redirectWithError(res, "SSO session expired, please try again");
      return;
    }

    if (tx.state !== returnedState) {
      redirectWithError(res, "SSO state mismatch");
      return;
    }

    try {
      const discovery = await getDiscovery();
      const tokenParams = new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: config.oidc.redirectUri,
        client_id: config.oidc.clientId,
        code_verifier: String(tx.codeVerifier),
      });
      if (config.oidc.clientSecret) {
        tokenParams.set("client_secret", config.oidc.clientSecret);
      }

      const tokenResponse = await fetch(discovery.token_endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: tokenParams.toString(),
      });
      const tokenData = await tokenResponse.json().catch(() => ({}));
      if (!tokenResponse.ok || !tokenData.id_token) {
        throw new Error(
          tokenData.error_description ||
            tokenData.error ||
            `Token exchange failed (${tokenResponse.status})`,
        );
      }

      const jwks = getJwks(discovery.jwks_uri);
      const expectedIssuer = normalizeIssuer(config.oidc.issuerUrl);
      const validIssuers = [expectedIssuer, `${expectedIssuer}/`];
      if (discovery.issuer && !validIssuers.includes(discovery.issuer)) {
        validIssuers.push(discovery.issuer);
      }

      const { payload: idClaims } = await jwtVerify(tokenData.id_token, jwks, {
        issuer: validIssuers,
        audience: config.oidc.clientId,
      });

      if (idClaims.nonce !== tx.nonce) {
        throw new Error("Invalid ID token nonce");
      }

      let email =
        typeof idClaims.email === "string" ? idClaims.email.trim().toLowerCase() : "";
      let name =
        (typeof idClaims.name === "string" && idClaims.name.trim()) ||
        (typeof idClaims.preferred_username === "string" &&
          idClaims.preferred_username.trim()) ||
        "";
      const sub = typeof idClaims.sub === "string" ? idClaims.sub : "";
      let groups = extractGroups(idClaims, config.oidc.groupsClaim);

      if (
        (!email || !name || groups.length === 0) &&
        tokenData.access_token &&
        discovery.userinfo_endpoint
      ) {
        const userinfoResponse = await fetch(discovery.userinfo_endpoint, {
          headers: { Authorization: `Bearer ${tokenData.access_token}` },
        });
        if (userinfoResponse.ok) {
          const userinfo = await userinfoResponse.json().catch(() => ({}));
          if (!email && typeof userinfo.email === "string") {
            email = userinfo.email.trim().toLowerCase();
          }
          if (!name) {
            name =
              (typeof userinfo.name === "string" && userinfo.name.trim()) ||
              (typeof userinfo.preferred_username === "string" &&
                userinfo.preferred_username.trim()) ||
              "";
          }
          const infoGroups = extractGroups(userinfo, config.oidc.groupsClaim);
          groups = [...new Set([...groups, ...infoGroups])];
        }
      }

      if (!sub || !email) {
        throw new Error("OIDC provider did not return required sub/email claims");
      }
      if (!name) name = email.split("@")[0];

      const groupGrantsAdmin = isAdminByGroups(groups, config.oidc.adminGroups);
      let user = await store.getUserByOidcSub(sub);

      if (!user) {
        const existingByEmail = await store.getUserByEmail(email);
        if (existingByEmail) {
          const updates = {
            oidcSub: sub,
            authProvider:
              existingByEmail.auth_provider === "local"
                ? "hybrid"
                : existingByEmail.auth_provider,
          };
          if (config.oidc.syncRoles && config.oidc.adminGroups.length > 0) {
            const nextRole = groupGrantsAdmin ? "admin" : "user";
            if (
              existingByEmail.role === "admin" &&
              nextRole === "user" &&
              (await store.countActiveAdmins()) <= 1
            ) {
              // Preserve the last active admin
            } else {
              updates.role = nextRole;
            }
          }
          user = await store.updateUser(existingByEmail.id, updates);
        } else {
          if (!config.oidc.autoProvision) {
            redirectWithError(
              res,
              "Your account is not provisioned. Contact an administrator.",
            );
            return;
          }
          user = await store.createUser({
            email,
            name,
            passwordHash: null,
            role: groupGrantsAdmin ? "admin" : "user",
            authProvider: "oidc",
            oidcSub: sub,
            isActive: true,
          });
        }
      } else if (config.oidc.syncRoles && config.oidc.adminGroups.length > 0) {
        const nextRole = groupGrantsAdmin ? "admin" : "user";
        if (nextRole !== user.role) {
          const canDemote =
            nextRole === "admin" || (await store.countActiveAdmins()) > 1;
          if (canDemote) {
            user = await store.updateUser(user.id, { role: nextRole });
          }
        }
      }

      if (!user.is_active) {
        redirectWithError(res, "Your account is disabled");
        return;
      }

      await issueSession(req, res, user);
      const returnTo =
        typeof tx.returnTo === "string" &&
        tx.returnTo.startsWith("/") &&
        !tx.returnTo.startsWith("//")
          ? tx.returnTo
          : "/";
      res.redirect(302, returnTo);
    } catch (error) {
      console.error("[oidc] callback error:", error.message);
      redirectWithError(res, "SSO authentication failed");
    }
  });

  return router;
}
