import crypto from "node:crypto";
import pg from "pg";

const { Pool } = pg;

export function createPool(databaseUrl) {
  return new Pool({
    connectionString: databaseUrl,
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
}

export async function initDatabase(pool) {
  await pool.query(`
    CREATE EXTENSION IF NOT EXISTS pgcrypto;

    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT,
      role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
      auth_provider TEXT NOT NULL DEFAULT 'local' CHECK (auth_provider IN ('local', 'oidc', 'hybrid')),
      oidc_sub TEXT UNIQUE,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS preferences JSONB NOT NULL DEFAULT '{}'::jsonb;

    CREATE TABLE IF NOT EXISTS workspaces (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      created_by UUID REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS workspace_members (
      workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      added_by UUID REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (workspace_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS diagrams (
      id TEXT PRIMARY KEY,
      workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      document JSONB NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      created_by UUID REFERENCES users(id) ON DELETE SET NULL,
      updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_diagrams_workspace_updated
      ON diagrams (workspace_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS applied_operations (
      diagram_id TEXT NOT NULL REFERENCES diagrams(id) ON DELETE CASCADE,
      operation_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (diagram_id, operation_id)
    );

    CREATE TABLE IF NOT EXISTS api_keys (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      key_id TEXT NOT NULL UNIQUE,
      prefix TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      scopes TEXT NOT NULL DEFAULT 'diagrams:read,diagrams:write,workspaces:read',
      last_used_at TIMESTAMPTZ,
      revoked_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_api_keys_user
      ON api_keys (user_id);
  `);
}

function slugify(input) {
  const base = String(input || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return base || `workspace-${crypto.randomBytes(3).toString("hex")}`;
}

export function sanitizeUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    authProvider: row.auth_provider,
    isActive: row.is_active,
    preferences: row.preferences || {},
    workspaceCount:
      row.workspace_count !== undefined ? Number(row.workspace_count) : undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function formatWorkspace(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description,
    createdBy: row.created_by,
    diagramCount:
      row.diagram_count !== undefined ? Number(row.diagram_count) : 0,
    memberCount:
      row.member_count !== undefined ? Number(row.member_count) : 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function formatDiagramSummary(row) {
  if (!row) return null;
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    workspace_name: row.workspace_name ?? null,
    name: row.name,
    database_type: row.database_type || "postgresql",
    version: row.version,
    created_by: row.created_by,
    updated_by: row.updated_by,
    updated_by_name: row.updated_by_name ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function formatDiagramFull(row) {
  if (!row) return null;
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    workspace_name: row.workspace_name ?? null,
    name: row.name,
    document: row.document,
    version: row.version,
    created_by: row.created_by,
    updated_by: row.updated_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function formatApiKey(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scopes: String(row.scopes || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  };
}

export function createStore(pool) {
  async function generateUniqueSlug(name) {
    const base = slugify(name);
    let candidate = base;
    for (let i = 0; i < 10; i++) {
      const existing = await pool.query(
        "SELECT 1 FROM workspaces WHERE slug = $1",
        [candidate],
      );
      if (existing.rowCount === 0) return candidate;
      candidate = `${base}-${crypto.randomBytes(2).toString("hex")}`;
    }
    return `${base}-${crypto.randomUUID().slice(0, 8)}`;
  }

  const store = {
    pool,

    async ping() {
      await pool.query("SELECT 1");
    },

    // --- Users ---
    async countUsers() {
      const { rows } = await pool.query("SELECT COUNT(*)::int AS count FROM users");
      return rows[0].count;
    },

    async countActiveAdmins() {
      const { rows } = await pool.query(
        "SELECT COUNT(*)::int AS count FROM users WHERE role = 'admin' AND is_active = TRUE",
      );
      return rows[0].count;
    },

    async getUserById(id) {
      const { rows } = await pool.query("SELECT * FROM users WHERE id = $1", [
        id,
      ]);
      return rows[0] || null;
    },

    async getUserByEmail(email) {
      const { rows } = await pool.query(
        "SELECT * FROM users WHERE LOWER(email) = LOWER($1)",
        [email],
      );
      return rows[0] || null;
    },

    async getUserByOidcSub(sub) {
      const { rows } = await pool.query(
        "SELECT * FROM users WHERE oidc_sub = $1",
        [sub],
      );
      return rows[0] || null;
    },

    async listUsers() {
      const { rows } = await pool.query(`
        SELECT
          u.*,
          COUNT(wm.workspace_id)::int AS workspace_count
        FROM users u
        LEFT JOIN workspace_members wm ON wm.user_id = u.id
        GROUP BY u.id
        ORDER BY u.created_at ASC
      `);
      return rows.map(sanitizeUser);
    },

    async createUser({
      email,
      name,
      passwordHash = null,
      role = "user",
      authProvider = "local",
      oidcSub = null,
      isActive = true,
    }) {
      const { rows } = await pool.query(
        `INSERT INTO users (email, name, password_hash, role, auth_provider, oidc_sub, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [
          email.trim().toLowerCase(),
          name.trim(),
          passwordHash,
          role,
          authProvider,
          oidcSub,
          isActive,
        ],
      );
      return rows[0];
    },

    async updateUser(id, updates) {
      const fields = [];
      const values = [];
      let index = 1;

      const map = {
        name: "name",
        email: "email",
        passwordHash: "password_hash",
        role: "role",
        authProvider: "auth_provider",
        oidcSub: "oidc_sub",
        isActive: "is_active",
      };

      for (const [key, column] of Object.entries(map)) {
        if (updates[key] !== undefined) {
          fields.push(`${column} = $${index++}`);
          const value =
            key === "email"
              ? String(updates[key]).trim().toLowerCase()
              : key === "name"
                ? String(updates[key]).trim()
                : updates[key];
          values.push(value);
        }
      }

      if (fields.length === 0) {
        return store.getUserById(id);
      }

      fields.push("updated_at = NOW()");
      values.push(id);

      const { rows } = await pool.query(
        `UPDATE users SET ${fields.join(", ")} WHERE id = $${index} RETURNING *`,
        values,
      );
      return rows[0] || null;
    },

    async deleteUser(id) {
      const result = await pool.query("DELETE FROM users WHERE id = $1", [id]);
      return result.rowCount > 0;
    },

    async updateUserPreferences(id, preferences) {
      const { rows } = await pool.query(
        `UPDATE users
         SET preferences = $1::jsonb, updated_at = NOW()
         WHERE id = $2
         RETURNING *`,
        [JSON.stringify(preferences || {}), id],
      );
      return rows[0] || null;
    },

    // --- Workspaces ---
    async listWorkspacesForUser(user) {
      if (user.role === "admin") {
        const { rows } = await pool.query(`
          SELECT
            w.*,
            (SELECT COUNT(*)::int FROM diagrams d WHERE d.workspace_id = w.id) AS diagram_count,
            (SELECT COUNT(*)::int FROM workspace_members wm WHERE wm.workspace_id = w.id) AS member_count
          FROM workspaces w
          ORDER BY w.updated_at DESC, w.name ASC
        `);
        return rows.map(formatWorkspace);
      }
      const { rows } = await pool.query(
        `
        SELECT
          w.*,
          (SELECT COUNT(*)::int FROM diagrams d WHERE d.workspace_id = w.id) AS diagram_count,
          (SELECT COUNT(*)::int FROM workspace_members wm2 WHERE wm2.workspace_id = w.id) AS member_count
        FROM workspaces w
        INNER JOIN workspace_members wm ON wm.workspace_id = w.id
        WHERE wm.user_id = $1
        ORDER BY w.updated_at DESC, w.name ASC
        `,
        [user.id],
      );
      return rows.map(formatWorkspace);
    },

    async getWorkspaceById(id) {
      const { rows } = await pool.query(
        `
        SELECT
          w.*,
          (SELECT COUNT(*)::int FROM diagrams d WHERE d.workspace_id = w.id) AS diagram_count,
          (SELECT COUNT(*)::int FROM workspace_members wm WHERE wm.workspace_id = w.id) AS member_count
        FROM workspaces w
        WHERE w.id = $1
        `,
        [id],
      );
      return formatWorkspace(rows[0]);
    },

    async getWorkspaceBySlug(slug) {
      const { rows } = await pool.query(
        "SELECT * FROM workspaces WHERE slug = $1",
        [slug],
      );
      return formatWorkspace(rows[0]);
    },

    async createWorkspace({ name, description = "", createdBy = null, slug = null }) {
      const finalSlug = slug || (await generateUniqueSlug(name));
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const { rows } = await client.query(
          `INSERT INTO workspaces (name, slug, description, created_by)
           VALUES ($1, $2, $3, $4)
           RETURNING *`,
          [name.trim(), finalSlug, String(description || "").trim(), createdBy],
        );
        const workspace = rows[0];
        if (createdBy) {
          await client.query(
            `INSERT INTO workspace_members (workspace_id, user_id, added_by)
             VALUES ($1, $2, $2)
             ON CONFLICT (workspace_id, user_id) DO NOTHING`,
            [workspace.id, createdBy],
          );
        }
        await client.query("COMMIT");
        return store.getWorkspaceById(workspace.id);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },

    async updateWorkspace(id, { name, description }) {
      const fields = [];
      const values = [];
      let idx = 1;
      if (name !== undefined) {
        fields.push(`name = $${idx++}`);
        values.push(name.trim());
      }
      if (description !== undefined) {
        fields.push(`description = $${idx++}`);
        values.push(String(description).trim());
      }
      if (fields.length === 0) return store.getWorkspaceById(id);
      fields.push("updated_at = NOW()");
      values.push(id);
      const { rowCount } = await pool.query(
        `UPDATE workspaces SET ${fields.join(", ")} WHERE id = $${idx}`,
        values,
      );
      if (rowCount === 0) return null;
      return store.getWorkspaceById(id);
    },

    async deleteWorkspace(id) {
      const result = await pool.query("DELETE FROM workspaces WHERE id = $1", [
        id,
      ]);
      return result.rowCount > 0;
    },

    async isWorkspaceMember(workspaceId, userId) {
      const { rowCount } = await pool.query(
        "SELECT 1 FROM workspace_members WHERE workspace_id = $1 AND user_id = $2",
        [workspaceId, userId],
      );
      return rowCount > 0;
    },

    async canAccessWorkspace(user, workspaceId) {
      if (!user || !workspaceId) return false;
      if (user.role === "admin") return true;
      return store.isWorkspaceMember(workspaceId, user.id);
    },

    async listWorkspaceMembers(workspaceId) {
      const { rows } = await pool.query(
        `
        SELECT u.id, u.email, u.name, u.role, u.auth_provider, u.is_active, wm.created_at AS added_at
        FROM workspace_members wm
        INNER JOIN users u ON u.id = wm.user_id
        WHERE wm.workspace_id = $1
        ORDER BY wm.created_at ASC, u.name ASC
        `,
        [workspaceId],
      );
      return rows.map((row) => ({
        id: row.id,
        email: row.email,
        name: row.name,
        role: row.role,
        authProvider: row.auth_provider,
        isActive: row.is_active,
        addedAt: row.added_at,
      }));
    },

    async addWorkspaceMember(workspaceId, userId, addedBy = null) {
      await pool.query(
        `INSERT INTO workspace_members (workspace_id, user_id, added_by)
         VALUES ($1, $2, $3)
         ON CONFLICT (workspace_id, user_id) DO NOTHING`,
        [workspaceId, userId, addedBy],
      );
      return store.listWorkspaceMembers(workspaceId);
    },

    async removeWorkspaceMember(workspaceId, userId) {
      const result = await pool.query(
        "DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2",
        [workspaceId, userId],
      );
      return result.rowCount > 0;
    },

    // --- Diagrams ---
    async listDiagramsForUser(user, { workspaceId = null } = {}) {
      const conditions = [];
      const values = [];
      let idx = 1;

      if (workspaceId) {
        conditions.push(`d.workspace_id = $${idx++}`);
        values.push(workspaceId);
      }

      if (user.role !== "admin") {
        conditions.push(
          `EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = d.workspace_id AND wm.user_id = $${idx++})`,
        );
        values.push(user.id);
      }

      const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
      const { rows } = await pool.query(
        `
        SELECT
          d.id,
          d.workspace_id,
          w.name AS workspace_name,
          d.name,
          d.document->>'database' AS database_type,
          d.version,
          d.created_by,
          d.updated_by,
          u.name AS updated_by_name,
          d.created_at,
          d.updated_at
        FROM diagrams d
        INNER JOIN workspaces w ON w.id = d.workspace_id
        LEFT JOIN users u ON u.id = d.updated_by
        ${where}
        ORDER BY d.updated_at DESC
        `,
        values,
      );
      return rows.map(formatDiagramSummary);
    },

    async getDiagram(id) {
      const { rows } = await pool.query(
        `
        SELECT d.*, w.name AS workspace_name
        FROM diagrams d
        INNER JOIN workspaces w ON w.id = d.workspace_id
        WHERE d.id = $1
        `,
        [id],
      );
      return formatDiagramFull(rows[0]);
    },

    async createDiagram({ id, workspaceId, name, document, userId = null }) {
      const { rows } = await pool.query(
        `
        INSERT INTO diagrams (id, workspace_id, name, document, version, created_by, updated_by)
        VALUES ($1, $2, $3, $4::jsonb, 1, $5, $5)
        RETURNING *
        `,
        [id, workspaceId, name.trim(), JSON.stringify(document), userId],
      );
      await pool.query(
        "UPDATE workspaces SET updated_at = NOW() WHERE id = $1",
        [workspaceId],
      );
      return store.getDiagram(rows[0].id);
    },

    async updateSnapshot({
      id,
      name,
      document,
      baseVersion,
      operationId = null,
      userId = null,
    }) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const { rows } = await client.query(
          `SELECT * FROM diagrams WHERE id = $1 FOR UPDATE`,
          [id],
        );
        const current = rows[0];
        if (!current) {
          await client.query("ROLLBACK");
          return { status: "not_found" };
        }

        if (operationId) {
          const dup = await client.query(
            `SELECT version FROM applied_operations WHERE diagram_id = $1 AND operation_id = $2`,
            [id, operationId],
          );
          if (dup.rowCount > 0) {
            await client.query("COMMIT");
            return {
              status: "duplicate",
              diagram: await store.getDiagram(id),
            };
          }
        }

        if (current.version !== baseVersion) {
          await client.query("COMMIT");
          return {
            status: "conflict",
            diagram: await store.getDiagram(id),
          };
        }

        const nextVersion = current.version + 1;
        const nextName =
          typeof name === "string" && name.trim().length > 0
            ? name.trim()
            : current.name;

        await client.query(
          `UPDATE diagrams
           SET name = $1, document = $2::jsonb, version = $3, updated_by = $4, updated_at = NOW()
           WHERE id = $5`,
          [nextName, JSON.stringify(document), nextVersion, userId, id],
        );

        await client.query(
          "UPDATE workspaces SET updated_at = NOW() WHERE id = $1",
          [current.workspace_id],
        );

        if (operationId) {
          await client.query(
            `INSERT INTO applied_operations (diagram_id, operation_id, version)
             VALUES ($1, $2, $3)`,
            [id, operationId, nextVersion],
          );
        }

        await client.query("COMMIT");
        return {
          status: "updated",
          diagram: await store.getDiagram(id),
        };
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },

    async deleteDiagram(id) {
      const result = await pool.query("DELETE FROM diagrams WHERE id = $1", [
        id,
      ]);
      return result.rowCount > 0;
    },

    // --- API Keys ---
    async listApiKeys(userId) {
      const { rows } = await pool.query(
        `SELECT * FROM api_keys
         WHERE user_id = $1 AND revoked_at IS NULL
         ORDER BY created_at DESC`,
        [userId],
      );
      return rows.map(formatApiKey);
    },

    async createApiKey({ userId, name, keyId, prefix, tokenHash, scopes }) {
      const scopesText = Array.isArray(scopes) ? scopes.join(",") : scopes;
      const { rows } = await pool.query(
        `INSERT INTO api_keys (user_id, name, key_id, prefix, token_hash, scopes)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [userId, name.trim(), keyId, prefix, tokenHash, scopesText],
      );
      return formatApiKey(rows[0]);
    },

    async getApiKeyByKeyId(keyId) {
      const { rows } = await pool.query(
        `SELECT ak.*, u.email AS user_email, u.name AS user_name, u.role AS user_role,
                u.auth_provider AS user_auth_provider, u.is_active AS user_is_active,
                u.created_at AS user_created_at, u.updated_at AS user_updated_at
         FROM api_keys ak
         INNER JOIN users u ON u.id = ak.user_id
         WHERE ak.key_id = $1`,
        [keyId],
      );
      return rows[0] || null;
    },

    async touchApiKeyLastUsed(id) {
      try {
        await pool.query(
          "UPDATE api_keys SET last_used_at = NOW() WHERE id = $1",
          [id],
        );
      } catch {
        // Non-critical audit timestamp update
      }
    },

    async revokeApiKey(id, userId) {
      const result = await pool.query(
        `UPDATE api_keys SET revoked_at = NOW()
         WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
        [id, userId],
      );
      return result.rowCount > 0;
    },
  };

  return store;
}

export async function seedBootstrapAdmin(store, config, hashPassword) {
  const count = await store.countUsers();
  if (count > 0) return null;

  const { email, password, name } = config.bootstrapAdmin;
  if (!email || !password) return null;

  const admin = await store.createUser({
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
    createdBy: admin.id,
  });

  console.log(`[bootstrap] Created initial admin account: ${email}`);
  return admin;
}
