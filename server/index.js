import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cookieParser from "cookie-parser";
import express from "express";
import {
  ALLOWED_API_KEY_SCOPES,
  REFRESH_COOKIE_NAME,
  clearAuthCookies,
  createAuthMiddleware,
  generateApiKey,
  hashPassword,
  setAccessCookie,
  setAuthCookies,
  signAccessToken,
  signRefreshToken,
  verifyJwtToken,
  verifyPassword,
} from "./auth.js";
import { loadConfig } from "./config.js";
import {
  createPool,
  createStore,
  initDatabase,
  sanitizeUser,
  seedBootstrapAdmin,
} from "./database.js";
import { createOidcRouter } from "./oidc.js";
import { DIAGRAM_ID_PATTERN, isPlainObject } from "./protocol.js";
import { attachCollaborationServer } from "./websocket.js";

/* global process */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAX_DOCUMENT_BYTES = "5mb";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isValidUuid(value) {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

function validDiagramPayload(body) {
  return (
    isPlainObject(body) &&
    typeof body.name === "string" &&
    body.name.trim().length > 0 &&
    body.name.length <= 200 &&
    isPlainObject(body.document)
  );
}

export async function createApplication({
  config = loadConfig(),
  pool = null,
  staticPath = null,
} = {}) {
  const dbPool = pool || createPool(config.databaseUrl);
  await initDatabase(dbPool);
  const store = createStore(dbPool);
  await seedBootstrapAdmin(store, config, hashPassword);

  const { requireAuth, requireAdmin, requireScope } = createAuthMiddleware(
    store,
    config,
  );

  const issueSession = async (req, res, user) => {
    const accessToken = await signAccessToken(user, config);
    const refreshToken = await signRefreshToken(user, config);
    setAuthCookies(req, res, { accessToken, refreshToken }, config);
  };

  const app = express();
  app.disable("x-powered-by");
  if (config.trustProxy) {
    app.set("trust proxy", 1);
  }
  app.use(cookieParser());
  app.use(express.json({ limit: MAX_DOCUMENT_BYTES }));

  const server = http.createServer(app);
  const collab = attachCollaborationServer(server, store, config);

  const validDiagramId = (req, res, next) => {
    if (!DIAGRAM_ID_PATTERN.test(req.params.id || "")) {
      res.status(400).json({ error: "Invalid diagram ID" });
      return;
    }
    next();
  };

  const validWorkspaceId = (req, res, next) => {
    if (!isValidUuid(req.params.workspaceId)) {
      res.status(400).json({ error: "Invalid workspace ID" });
      return;
    }
    next();
  };

  const validUserIdParam = (req, res, next) => {
    if (!isValidUuid(req.params.id)) {
      res.status(400).json({ error: "Invalid user ID" });
      return;
    }
    next();
  };

  // --- Health ---
  app.get("/api/health", async (_req, res) => {
    try {
      await store.ping();
      res.json({ status: "ok" });
    } catch (error) {
      res.status(503).json({ status: "error", error: error.message });
    }
  });

  // --- Auth ---
  app.get("/api/auth/config", async (_req, res, next) => {
    try {
      const userCount = await store.countUsers();
      res.json({
        localAuthEnabled: true,
        oidcEnabled: config.oidc.enabled,
        oidcProviderName: config.oidc.providerName,
        needsSetup: userCount === 0,
      });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/auth/setup", async (req, res, next) => {
    try {
      const userCount = await store.countUsers();
      if (userCount > 0) {
        res.status(409).json({ error: "Initial setup has already been completed" });
        return;
      }
      const email =
        typeof req.body?.email === "string"
          ? req.body.email.trim().toLowerCase()
          : "";
      const name =
        typeof req.body?.name === "string" ? req.body.name.trim() : "";
      const password =
        typeof req.body?.password === "string" ? req.body.password : "";

      if (!EMAIL_PATTERN.test(email) || !name || password.length < 8) {
        res.status(400).json({
          error: "Valid name, email, and password (min 8 chars) are required",
        });
        return;
      }

      const user = await store.createUser({
        email,
        name,
        passwordHash: hashPassword(password),
        role: "admin",
        authProvider: "local",
        isActive: true,
      });
      await store.createWorkspace({
        name: "General",
        slug: "general",
        description: "Default workspace for database diagrams",
        createdBy: user.id,
      });
      await issueSession(req, res, user);
      res.status(201).json({ user: sanitizeUser(user) });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/auth/login", async (req, res, next) => {
    try {
      const email =
        typeof req.body?.email === "string"
          ? req.body.email.trim().toLowerCase()
          : "";
      const password =
        typeof req.body?.password === "string" ? req.body.password : "";

      if (!email || !password) {
        res.status(400).json({ error: "Email and password are required" });
        return;
      }

      const user = await store.getUserByEmail(email);
      if (
        !user ||
        !user.is_active ||
        !user.password_hash ||
        !verifyPassword(password, user.password_hash)
      ) {
        res.status(401).json({ error: "Invalid email or password" });
        return;
      }

      await issueSession(req, res, user);
      res.json({ user: sanitizeUser(user) });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/auth/refresh", async (req, res) => {
    const refreshToken = req.cookies?.[REFRESH_COOKIE_NAME];
    if (!refreshToken) {
      res.status(401).json({ error: "Refresh token missing" });
      return;
    }
    try {
      const payload = await verifyJwtToken(refreshToken, config, "refresh");
      const user = await store.getUserById(payload.sub);
      if (!user || !user.is_active) {
        clearAuthCookies(req, res, config);
        res.status(401).json({ error: "Account unavailable" });
        return;
      }
      const accessToken = await signAccessToken(user, config);
      setAccessCookie(req, res, accessToken, config);
      res.json({ user: sanitizeUser(user) });
    } catch {
      clearAuthCookies(req, res, config);
      res.status(401).json({ error: "Invalid refresh token" });
    }
  });

  app.post("/api/auth/logout", (req, res) => {
    clearAuthCookies(req, res, config);
    res.status(204).end();
  });

  app.get("/api/auth/me", requireAuth, (req, res) => {
    res.json({
      user: sanitizeUser(req.user),
      authType: req.authType,
      scopes: req.authScopes,
    });
  });

  const sanitizeFieldList = (raw, fallback) => {
    if (!Array.isArray(raw)) return fallback;
    const seen = new Set();
    const out = [];
    for (const item of raw) {
      if (typeof item !== "string") continue;
      const trimmed = item.trim().slice(0, 64);
      if (!trimmed) continue;
      const lower = trimmed.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      out.push(trimmed);
      if (out.length >= 30) break;
    }
    return out;
  };

  const sanitizeSpacingPercent = (raw, fallback) => {
    const num = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(num)) return fallback;
    return Math.round(Math.min(500, Math.max(5, num)));
  };

  app.get("/api/auth/preferences", requireAuth, (req, res) => {
    res.json({ preferences: req.user.preferences || {} });
  });

  app.patch("/api/auth/preferences", requireAuth, async (req, res, next) => {
    try {
      const current = isPlainObject(req.user.preferences)
        ? req.user.preferences
        : {};
      const nextPrefs = { ...current };

      if (isPlainObject(req.body?.autoLayout)) {
        const incoming = req.body.autoLayout;
        const prevLayout = isPlainObject(current.autoLayout)
          ? current.autoLayout
          : {};
        const allowedModes = ["SMART_2D", "RIGHT", "DOWN"];
        nextPrefs.autoLayout = {
          mode: allowedModes.includes(incoming.mode)
            ? incoming.mode
            : allowedModes.includes(prevLayout.mode)
              ? prevLayout.mode
              : "SMART_2D",
          spacingPercent: sanitizeSpacingPercent(
            incoming.spacingPercent,
            sanitizeSpacingPercent(prevLayout.spacingPercent, 100),
          ),
          avoidLabelCollisions:
            typeof incoming.avoidLabelCollisions === "boolean"
              ? incoming.avoidLabelCollisions
              : typeof prevLayout.avoidLabelCollisions === "boolean"
                ? prevLayout.avoidLabelCollisions
                : true,
          reorderFields:
            typeof incoming.reorderFields === "boolean"
              ? incoming.reorderFields
              : typeof prevLayout.reorderFields === "boolean"
                ? prevLayout.reorderFields
                : false,
          freezeTop: sanitizeFieldList(
            incoming.freezeTop,
            Array.isArray(prevLayout.freezeTop) ? prevLayout.freezeTop : ["id"],
          ),
          freezeBottom: sanitizeFieldList(
            incoming.freezeBottom,
            Array.isArray(prevLayout.freezeBottom)
              ? prevLayout.freezeBottom
              : ["created_at", "updated_at"],
          ),
        };
      }

      const updated = await store.updateUserPreferences(req.user.id, nextPrefs);
      res.json({
        preferences: updated?.preferences || nextPrefs,
        user: sanitizeUser(updated),
      });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/auth/change-password", requireAuth, async (req, res, next) => {
    try {
      const currentPassword =
        typeof req.body?.currentPassword === "string"
          ? req.body.currentPassword
          : "";
      const newPassword =
        typeof req.body?.newPassword === "string" ? req.body.newPassword : "";

      if (newPassword.length < 8) {
        res
          .status(400)
          .json({ error: "New password must be at least 8 characters" });
        return;
      }

      if (req.user.password_hash) {
        if (!verifyPassword(currentPassword, req.user.password_hash)) {
          res.status(400).json({ error: "Current password is incorrect" });
          return;
        }
      }

      const nextProvider =
        req.user.auth_provider === "oidc" ? "hybrid" : req.user.auth_provider;
      await store.updateUser(req.user.id, {
        passwordHash: hashPassword(newPassword),
        authProvider: nextProvider,
      });
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  // --- OIDC / Keycloak ---
  app.use("/api/auth/oidc", createOidcRouter({ store, config, issueSession }));

  // --- API Keys ---
  app.get("/api/auth/api-keys", requireAuth, async (req, res, next) => {
    try {
      const keys = await store.listApiKeys(req.user.id);
      res.json({ apiKeys: keys, availableScopes: ALLOWED_API_KEY_SCOPES });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/auth/api-keys", requireAuth, async (req, res, next) => {
    try {
      const name =
        typeof req.body?.name === "string" ? req.body.name.trim() : "";
      if (!name || name.length > 100) {
        res.status(400).json({ error: "A valid key name is required" });
        return;
      }
      const requestedScopes = Array.isArray(req.body?.scopes)
        ? req.body.scopes.filter((s) => ALLOWED_API_KEY_SCOPES.includes(s))
        : [...ALLOWED_API_KEY_SCOPES];
      if (requestedScopes.length === 0) {
        res.status(400).json({ error: "At least one valid scope is required" });
        return;
      }

      const { token, keyId, prefix, tokenHash } = generateApiKey(
        config.apiKeyPepper,
      );
      const apiKey = await store.createApiKey({
        userId: req.user.id,
        name,
        keyId,
        prefix,
        tokenHash,
        scopes: requestedScopes,
      });
      res.status(201).json({ apiKey, token });
    } catch (error) {
      next(error);
    }
  });

  app.delete("/api/auth/api-keys/:id", requireAuth, async (req, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: "Invalid API key ID" });
        return;
      }
      const revoked = await store.revokeApiKey(req.params.id, req.user.id);
      if (!revoked) {
        res.status(404).json({ error: "API key not found" });
        return;
      }
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  // --- Admin Users ---
  app.get(
    "/api/admin/users",
    requireAuth,
    requireAdmin,
    async (_req, res, next) => {
      try {
        const users = await store.listUsers();
        res.json({ users });
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    "/api/admin/users",
    requireAuth,
    requireAdmin,
    async (req, res, next) => {
      try {
        const email =
          typeof req.body?.email === "string"
            ? req.body.email.trim().toLowerCase()
            : "";
        const name =
          typeof req.body?.name === "string" ? req.body.name.trim() : "";
        const password =
          typeof req.body?.password === "string" ? req.body.password : "";
        const role = req.body?.role === "admin" ? "admin" : "user";

        if (!EMAIL_PATTERN.test(email) || !name || password.length < 8) {
          res.status(400).json({
            error: "Valid name, email, and password (min 8 chars) are required",
          });
          return;
        }
        const existing = await store.getUserByEmail(email);
        if (existing) {
          res.status(409).json({ error: "User with this email already exists" });
          return;
        }

        const user = await store.createUser({
          email,
          name,
          passwordHash: hashPassword(password),
          role,
          authProvider: "local",
          isActive: true,
        });
        res.status(201).json({ user: sanitizeUser(user) });
      } catch (error) {
        next(error);
      }
    },
  );

  app.patch(
    "/api/admin/users/:id",
    requireAuth,
    requireAdmin,
    validUserIdParam,
    async (req, res, next) => {
      try {
        const target = await store.getUserById(req.params.id);
        if (!target) {
          res.status(404).json({ error: "User not found" });
          return;
        }

        const updates = {};
        if (typeof req.body?.name === "string" && req.body.name.trim()) {
          updates.name = req.body.name.trim();
        }
        if (req.body?.role === "admin" || req.body?.role === "user") {
          updates.role = req.body.role;
        }
        if (typeof req.body?.isActive === "boolean") {
          updates.isActive = req.body.isActive;
        }
        if (typeof req.body?.password === "string" && req.body.password.length > 0) {
          if (req.body.password.length < 8) {
            res
              .status(400)
              .json({ error: "Password must be at least 8 characters" });
            return;
          }
          updates.passwordHash = hashPassword(req.body.password);
          if (target.auth_provider === "oidc") {
            updates.authProvider = "hybrid";
          }
        }

        const demoting =
          target.role === "admin" &&
          (updates.role === "user" || updates.isActive === false);
        if (demoting && (await store.countActiveAdmins()) <= 1) {
          res
            .status(400)
            .json({ error: "Cannot demote or disable the last active admin" });
          return;
        }

        const updated = await store.updateUser(target.id, updates);
        res.json({ user: sanitizeUser(updated) });
      } catch (error) {
        next(error);
      }
    },
  );

  app.delete(
    "/api/admin/users/:id",
    requireAuth,
    requireAdmin,
    validUserIdParam,
    async (req, res, next) => {
      try {
        if (req.params.id === req.user.id) {
          res.status(400).json({ error: "Cannot delete your own account" });
          return;
        }
        const target = await store.getUserById(req.params.id);
        if (!target) {
          res.status(404).json({ error: "User not found" });
          return;
        }
        if (
          target.role === "admin" &&
          target.is_active &&
          (await store.countActiveAdmins()) <= 1
        ) {
          res
            .status(400)
            .json({ error: "Cannot delete the last active admin" });
          return;
        }
        await store.deleteUser(target.id);
        res.status(204).end();
      } catch (error) {
        next(error);
      }
    },
  );

  // --- Workspaces ---
  app.get(
    "/api/workspaces",
    requireAuth,
    requireScope("workspaces:read"),
    async (req, res, next) => {
      try {
        const workspaces = await store.listWorkspacesForUser(req.user);
        res.json({ workspaces });
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    "/api/workspaces",
    requireAuth,
    requireAdmin,
    async (req, res, next) => {
      try {
        const name =
          typeof req.body?.name === "string" ? req.body.name.trim() : "";
        const description =
          typeof req.body?.description === "string"
            ? req.body.description.trim()
            : "";
        if (!name || name.length > 120) {
          res.status(400).json({ error: "A valid workspace name is required" });
          return;
        }
        const workspace = await store.createWorkspace({
          name,
          description,
          createdBy: req.user.id,
        });
        res.status(201).json({ workspace });
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    "/api/workspaces/:workspaceId",
    requireAuth,
    requireScope("workspaces:read"),
    validWorkspaceId,
    async (req, res, next) => {
      try {
        const workspace = await store.getWorkspaceById(req.params.workspaceId);
        if (!workspace) {
          res.status(404).json({ error: "Workspace not found" });
          return;
        }
        if (!(await store.canAccessWorkspace(req.user, workspace.id))) {
          res.status(403).json({ error: "Access denied to this workspace" });
          return;
        }
        const [members, diagrams] = await Promise.all([
          store.listWorkspaceMembers(workspace.id),
          store.listDiagramsForUser(req.user, { workspaceId: workspace.id }),
        ]);
        res.json({ workspace, members, diagrams });
      } catch (error) {
        next(error);
      }
    },
  );

  app.patch(
    "/api/workspaces/:workspaceId",
    requireAuth,
    requireAdmin,
    validWorkspaceId,
    async (req, res, next) => {
      try {
        const updates = {};
        if (req.body?.name !== undefined) {
          if (
            typeof req.body.name !== "string" ||
            !req.body.name.trim() ||
            req.body.name.length > 120
          ) {
            res.status(400).json({ error: "Invalid workspace name" });
            return;
          }
          updates.name = req.body.name.trim();
        }
        if (req.body?.description !== undefined) {
          updates.description = String(req.body.description || "").slice(0, 500);
        }
        const workspace = await store.updateWorkspace(
          req.params.workspaceId,
          updates,
        );
        if (!workspace) {
          res.status(404).json({ error: "Workspace not found" });
          return;
        }
        res.json({ workspace });
      } catch (error) {
        next(error);
      }
    },
  );

  app.delete(
    "/api/workspaces/:workspaceId",
    requireAuth,
    requireAdmin,
    validWorkspaceId,
    async (req, res, next) => {
      try {
        const diagrams = await store.listDiagramsForUser(req.user, {
          workspaceId: req.params.workspaceId,
        });
        const deleted = await store.deleteWorkspace(req.params.workspaceId);
        if (!deleted) {
          res.status(404).json({ error: "Workspace not found" });
          return;
        }
        for (const d of diagrams) {
          collab.closeRoom(d.id, 4404, "Workspace deleted");
        }
        res.status(204).end();
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    "/api/workspaces/:workspaceId/members",
    requireAuth,
    validWorkspaceId,
    async (req, res, next) => {
      try {
        const workspace = await store.getWorkspaceById(req.params.workspaceId);
        if (!workspace) {
          res.status(404).json({ error: "Workspace not found" });
          return;
        }
        if (!(await store.canAccessWorkspace(req.user, workspace.id))) {
          res.status(403).json({ error: "Access denied to this workspace" });
          return;
        }
        const members = await store.listWorkspaceMembers(workspace.id);
        res.json({ members });
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    "/api/workspaces/:workspaceId/members",
    requireAuth,
    requireAdmin,
    validWorkspaceId,
    async (req, res, next) => {
      try {
        const workspace = await store.getWorkspaceById(req.params.workspaceId);
        if (!workspace) {
          res.status(404).json({ error: "Workspace not found" });
          return;
        }
        let targetUser = null;
        if (isValidUuid(req.body?.userId)) {
          targetUser = await store.getUserById(req.body.userId);
        } else if (typeof req.body?.email === "string") {
          targetUser = await store.getUserByEmail(req.body.email);
        }
        if (!targetUser) {
          res.status(404).json({ error: "User not found" });
          return;
        }
        const members = await store.addWorkspaceMember(
          workspace.id,
          targetUser.id,
          req.user.id,
        );
        res.status(201).json({ members });
      } catch (error) {
        next(error);
      }
    },
  );

  app.delete(
    "/api/workspaces/:workspaceId/members/:userId",
    requireAuth,
    requireAdmin,
    validWorkspaceId,
    async (req, res, next) => {
      try {
        if (!isValidUuid(req.params.userId)) {
          res.status(400).json({ error: "Invalid user ID" });
          return;
        }
        await store.removeWorkspaceMember(
          req.params.workspaceId,
          req.params.userId,
        );
        res.status(204).end();
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    "/api/workspaces/:workspaceId/diagrams",
    requireAuth,
    requireScope("diagrams:read"),
    validWorkspaceId,
    async (req, res, next) => {
      try {
        const workspace = await store.getWorkspaceById(req.params.workspaceId);
        if (!workspace) {
          res.status(404).json({ error: "Workspace not found" });
          return;
        }
        if (!(await store.canAccessWorkspace(req.user, workspace.id))) {
          res.status(403).json({ error: "Access denied to this workspace" });
          return;
        }
        const diagrams = await store.listDiagramsForUser(req.user, {
          workspaceId: workspace.id,
        });
        res.json({ diagrams });
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    "/api/workspaces/:workspaceId/diagrams",
    requireAuth,
    requireScope("diagrams:write"),
    validWorkspaceId,
    async (req, res, next) => {
      try {
        const workspace = await store.getWorkspaceById(req.params.workspaceId);
        if (!workspace) {
          res.status(404).json({ error: "Workspace not found" });
          return;
        }
        if (!(await store.canAccessWorkspace(req.user, workspace.id))) {
          res.status(403).json({ error: "Access denied to this workspace" });
          return;
        }
        if (!validDiagramPayload(req.body)) {
          res
            .status(400)
            .json({ error: "A valid name and document are required" });
          return;
        }
        const id = req.body.id ?? crypto.randomUUID();
        if (!DIAGRAM_ID_PATTERN.test(id)) {
          res.status(400).json({ error: "Invalid diagram ID" });
          return;
        }
        if (await store.getDiagram(id)) {
          res.status(409).json({ error: "Diagram already exists" });
          return;
        }
        const diagram = await store.createDiagram({
          id,
          workspaceId: workspace.id,
          name: req.body.name,
          document: req.body.document,
          userId: req.user.id,
        });
        res.status(201).json(diagram);
      } catch (error) {
        next(error);
      }
    },
  );

  // --- Diagrams ---
  app.get(
    "/api/diagrams",
    requireAuth,
    requireScope("diagrams:read"),
    async (req, res, next) => {
      try {
        const workspaceId =
          typeof req.query.workspaceId === "string"
            ? req.query.workspaceId
            : null;
        if (workspaceId) {
          if (!isValidUuid(workspaceId)) {
            res.status(400).json({ error: "Invalid workspace ID" });
            return;
          }
          if (!(await store.canAccessWorkspace(req.user, workspaceId))) {
            res.status(403).json({ error: "Access denied to this workspace" });
            return;
          }
        }
        const diagrams = await store.listDiagramsForUser(req.user, {
          workspaceId,
        });
        res.json({ diagrams });
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    "/api/diagrams",
    requireAuth,
    requireScope("diagrams:write"),
    async (req, res, next) => {
      try {
        if (!validDiagramPayload(req.body)) {
          res
            .status(400)
            .json({ error: "A valid name and document are required" });
          return;
        }
        const id = req.body.id ?? crypto.randomUUID();
        if (!DIAGRAM_ID_PATTERN.test(id)) {
          res.status(400).json({ error: "Invalid diagram ID" });
          return;
        }
        if (await store.getDiagram(id)) {
          res.status(409).json({ error: "Diagram already exists" });
          return;
        }

        let workspaceId = req.body.workspaceId || null;
        if (!workspaceId) {
          const workspaces = await store.listWorkspacesForUser(req.user);
          if (workspaces.length === 0) {
            res.status(400).json({
              error:
                "No accessible workspace found. Ask an administrator to add you to a workspace.",
            });
            return;
          }
          workspaceId = workspaces[0].id;
        } else {
          if (!isValidUuid(workspaceId)) {
            res.status(400).json({ error: "Invalid workspace ID" });
            return;
          }
          const ws = await store.getWorkspaceById(workspaceId);
          if (!ws) {
            res.status(404).json({ error: "Workspace not found" });
            return;
          }
          if (!(await store.canAccessWorkspace(req.user, workspaceId))) {
            res.status(403).json({ error: "Access denied to this workspace" });
            return;
          }
        }

        const diagram = await store.createDiagram({
          id,
          workspaceId,
          name: req.body.name,
          document: req.body.document,
          userId: req.user.id,
        });
        res.status(201).json(diagram);
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    "/api/diagrams/:id",
    requireAuth,
    requireScope("diagrams:read"),
    validDiagramId,
    async (req, res, next) => {
      try {
        const diagram = await store.getDiagram(req.params.id);
        if (!diagram) {
          res.status(404).json({ error: "Diagram not found" });
          return;
        }
        if (
          !(await store.canAccessWorkspace(req.user, diagram.workspace_id))
        ) {
          res.status(403).json({ error: "Access denied to this diagram" });
          return;
        }
        res.json(diagram);
      } catch (error) {
        next(error);
      }
    },
  );

  app.put(
    "/api/diagrams/:id",
    requireAuth,
    requireScope("diagrams:write"),
    validDiagramId,
    async (req, res, next) => {
      try {
        if (!validDiagramPayload(req.body) || !Number.isInteger(req.body.baseVersion)) {
          res.status(400).json({
            error: "A valid name, document, and baseVersion are required",
          });
          return;
        }
        const existing = await store.getDiagram(req.params.id);
        if (!existing) {
          res.status(404).json({ error: "Diagram not found" });
          return;
        }
        if (
          !(await store.canAccessWorkspace(req.user, existing.workspace_id))
        ) {
          res.status(403).json({ error: "Access denied to this diagram" });
          return;
        }
        const result = await store.updateSnapshot({
          id: req.params.id,
          name: req.body.name,
          document: req.body.document,
          baseVersion: req.body.baseVersion,
          operationId:
            typeof req.body.operationId === "string"
              ? req.body.operationId
              : null,
          userId: req.user.id,
        });
        if (result.status === "not_found") {
          res.status(404).json({ error: "Diagram not found" });
          return;
        }
        if (result.status === "conflict") {
          res
            .status(409)
            .json({ error: "Version conflict", diagram: result.diagram });
          return;
        }
        if (result.status === "updated") {
          collab.broadcastSnapshotUpdate(result.diagram, {
            id: req.user.id,
            name: req.user.name,
            source: req.authType,
          });
        }
        res.json(result.diagram);
      } catch (error) {
        next(error);
      }
    },
  );

  app.delete(
    "/api/diagrams/:id",
    requireAuth,
    requireScope("diagrams:write"),
    validDiagramId,
    async (req, res, next) => {
      try {
        const existing = await store.getDiagram(req.params.id);
        if (!existing) {
          res.status(404).json({ error: "Diagram not found" });
          return;
        }
        if (
          !(await store.canAccessWorkspace(req.user, existing.workspace_id))
        ) {
          res.status(403).json({ error: "Access denied to this diagram" });
          return;
        }
        await store.deleteDiagram(req.params.id);
        collab.closeRoom(req.params.id, 4404, "Diagram deleted");
        res.status(204).end();
      } catch (error) {
        next(error);
      }
    },
  );

  const assets = staticPath || path.resolve(__dirname, "../dist");
  if (fs.existsSync(assets)) {
    app.use(express.static(assets));
    app.get("*splat", (_req, res) =>
      res.sendFile(path.join(assets, "index.html")),
    );
  }

  app.use((error, _req, res, next) => {
    void next;
    console.error("Request failed:", error.message);
    if (error?.type === "entity.too.large") {
      res.status(413).json({ error: "Request body is too large" });
    } else if (error?.code === "23505") {
      res.status(409).json({ error: "Resource already exists" });
    } else if (error?.code === "22P02") {
      res.status(400).json({ error: "Invalid identifier format" });
    } else {
      res.status(500).json({ error: "Internal server error" });
    }
  });

  return { app, server, collab, pool: dbPool, store };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const config = loadConfig();
  createApplication({ config })
    .then(({ server }) => {
      server.listen(config.port, "0.0.0.0", () => {
        console.log(
          `drawDB backend listening on http://0.0.0.0:${config.port} (OIDC: ${config.oidc.enabled ? config.oidc.providerName : "disabled"})`,
        );
      });
    })
    .catch((error) => {
      console.error("Failed to start drawDB backend:", error);
      process.exit(1);
    });
}
