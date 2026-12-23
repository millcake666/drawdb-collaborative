# drawDB Collaborative (Self-Hosted Edition)

Self-hosted multi-container fork of `yms2772/drawdb-collaborative` with:

- **Separated containers:** `postgres`, `backend` (Node.js ESM + Express + WebSocket), `frontend` (React/Vite + Nginx reverse proxy), and `mcp` (lightweight Python FastMCP server).
- **PostgreSQL storage:** Replaces SQLite with `pg` (`JSONB` documents, transactional optimistic locking, `applied_operations` idempotency).
- **Live collaboration + REST/MCP broadcast:** Updates made via `PUT /api/diagrams/:id` or MCP tools broadcast `operation_applied` over WebSocket (`/ws/diagrams/:id`) in real time to all open browser tabs.
- **Authentication:** Local email + password (scrypt + HttpOnly JWT cookies with silent refresh), corporate **Keycloak OIDC** (Authorization Code + PKCE S256), and personal **API keys** (`ddb_...`).
- **RBAC & Workspaces:**
  - `admin`: manages users, sees all workspaces, creates/edits/deletes workspaces, assigns/removes workspace members.
  - `user`: accesses assigned workspaces and collaborates on diagrams inside them.
- **Python MCP Server (`mcp/`):** Read & write diagrams, tables, relationships, and export SQL DDL from AI agents.

## Quick Start

```bash
cp .env.example .env
# Edit .env (set JWT_SECRET, BOOTSTRAP_ADMIN_EMAIL, BOOTSTRAP_ADMIN_PASSWORD)
docker compose up -d --build
```

Services:

| Service | Default URL | Description |
| --- | --- | --- |
| Frontend (Nginx) | `http://localhost:3000` | Web UI, `/api/` and `/ws/` reverse proxy |
| MCP Server | `http://localhost:8090/mcp` | Streamable HTTP MCP endpoint (`/health` for healthcheck) |
| PostgreSQL | `127.0.0.1:5433` | Database (`drawdb`) |

Default `.env.example` bootstrap admin: `admin@local.dev` / `admin12345`.

## Corporate Keycloak SSO

Set in `.env`:

```env
OIDC_ENABLED=true
OIDC_PROVIDER_NAME=Keycloak
OIDC_ISSUER_URL=https://keycloak.yourcompany.com/realms/your-realm
# Optional if backend reaches Keycloak via internal Docker/cluster URL:
# OIDC_DISCOVERY_URL=http://keycloak:8080/realms/your-realm
OIDC_CLIENT_ID=drawdb
OIDC_CLIENT_SECRET=your-client-secret
OIDC_REDIRECT_URI=http://localhost:3000/api/auth/oidc/callback
OIDC_SCOPES=openid profile email
OIDC_ADMIN_GROUPS=admins,drawdb-admins
OIDC_GROUPS_CLAIM=groups
OIDC_AUTO_PROVISION=true
OIDC_SYNC_ROLES=false
```

To test Keycloak locally:

```bash
docker compose -f compose.oidc.yml up -d
# Then enable OIDC in .env with:
# OIDC_ISSUER_URL=http://localhost:8080/realms/drawdb
# OIDC_DISCOVERY_URL=http://keycloak:8080/realms/drawdb
# OIDC_CLIENT_SECRET=drawdb-dev-secret
```

Test SSO accounts in the imported realm:
- `sso-admin@local.dev` / `admin12345` (group `admins` -> drawDB `admin`)
- `sso-user@local.dev` / `user12345` (group `users` -> drawDB `user`)

## MCP Setup (AI Agents)

1. Open **API Keys & MCP** in the sidebar and generate a `ddb_...` key.
2. Add to your MCP client config (Claude Code, Cursor, Antigravity):

```json
{
  "mcpServers": {
    "drawdb": {
      "url": "http://localhost:8090/mcp",
      "headers": {
        "Authorization": "Bearer ddb_your_api_key_here"
      }
    }
  }
}
```

Available MCP tools: `list_workspaces`, `list_diagrams`, `get_diagram`, `get_diagram_summary`, `create_diagram`, `update_diagram_document`, `upsert_table`, `delete_table`, `add_relationship`, `delete_relationship`, `auto_layout_diagram`, `export_diagram_sql`, `delete_diagram`.
