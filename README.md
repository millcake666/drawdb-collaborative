# drawDB Collaborative (Self-Hosted Edition)

Self-hosted multi-container fork of `yms2772/drawdb-collaborative` built for team database design, corporate SSO, real-time collaboration, smart auto-layout, manual relationship editing, and AI agent access via MCP.

## Architecture

| Service | Stack | Default Address | Description |
| --- | --- | --- | --- |
| `frontend` | React + Vite 8 + Nginx (unprivileged) | `http://localhost:3000` | Web editor UI, `/api/` and `/ws/` reverse proxy |
| `backend` | Node.js ESM + Express + WebSocket | Internal (`:3000`) | REST API, auth/OIDC, RBAC, real-time collaboration hub |
| `postgres` | PostgreSQL 16 (`postgres:16-alpine`) | `127.0.0.1:5433` | Primary storage (`JSONB` documents & user preferences) |
| `mcp` | Python 3.12 + FastMCP (Streamable HTTP) | `http://localhost:8090/mcp` | MCP server for AI agents (`/health` for healthcheck) |
| `keycloak` *(optional)* | Keycloak (`compose.oidc.yml`) | `http://localhost:8080/admin` | Local SSO realm (`drawdb`) for testing OIDC integration |

## Key Features

### Storage & Real-Time Collaboration
- **PostgreSQL storage:** Replaces SQLite with `pg` (`JSONB` diagram documents including custom relationship `waypoints`, `users.preferences` JSONB, transactional optimistic locking, and `applied_operations` idempotency).
- **Live collaboration:** WebSocket rooms (`/ws/diagrams/:id`) with live cursors, collaborative table locks, and instant `operation_applied` broadcasts on both REST `PUT /api/diagrams/:id` and MCP mutations.

### Authentication, SSO & RBAC
- **Local login:** Email + password (`scrypt` password hashing, HttpOnly JWT access/refresh cookies with silent refresh).
- **Corporate Keycloak / OIDC SSO:** Authorization Code flow with PKCE (`S256`), group/role claim mapping, auto-provisioning, and optional role sync.
- **Personal API Keys:** Scoped `ddb_...` tokens managed from the **API Keys & MCP** UI page.
- **RBAC & Workspaces:**
  - `admin`: manages users, views all workspaces, creates/edits/deletes workspaces, assigns/removes workspace members.
  - `user`: accesses assigned workspaces and collaborates on diagrams inside them.

### Smart 2D Auto-Layout & Obstacle-Avoiding Routing
- **Strictly manual trigger:** Runs only via the toolbar **Auto layout** button or `Ctrl+Shift+L` (never runs automatically on SQL/DBML import).
- **Non-blocking Web Worker:** Executes ELK + topology layout off the main thread with a live progress bar, table locking during multi-user layout, and bulk Undo/Redo (`Ctrl+Z` / `Ctrl+Shift+Z`).
- **Layout modes:**
  - `SMART_2D` *(default)*: 100% schema-agnostic topological super-hub detection, community clustering (Label Propagation + Jaccard similarity), and connectivity-ordered 2D skyline packing.
  - `RIGHT`: hierarchical ELK layered layout (Left → Right).
  - `DOWN`: hierarchical ELK layered layout (Top → Bottom).
- **Joint table + edge optimization:** Minimizes port-level crossings, supports column-shift refinement for smaller clusters, and vertically aligns tables inside columns to produce straight **0-bend** FK lines where possible.
- **Persisted Auto-Layout settings** (`GET` / `PATCH /api/auth/preferences` → PostgreSQL `users.preferences.autoLayout`):
  - **Table spacing (`spacingPercent`):** `5% – 500%` (default **`100%`**; free numeric input with presets `10, 25, 50, 75, 100, 125, 150, 200, 300`).
  - **Label-collision avoidance (`avoidLabelCollisions`):** dynamically widens corridors for FK names.
  - **Optional field reordering (`reorderFields`):** reorders FK columns to reduce crossings while pinning `freezeTop` (default `["id"]`) and `freezeBottom` (default `["created_at", "updated_at"]`).
- **Clean routing & labels:** Unified crossing-minimal vertical corridors, clearance outside `1`/`n` cardinality badges, badge de-clumping, borderless FK labels with tight measured backdrop (`+2px`), and overflow hiding on ultra-dense hubs.

### Interactive Canvas & Manual Relationship Editing
- **Excalidraw-style relationship editing** (saved in PostgreSQL `document.references[].waypoints`):
  - Drag individual straight segments of a polyline (`ns-resize` / `ew-resize` / `move`).
  - Drag interior waypoints (with grid snap or soft `6px` orthogonal snap to neighbors).
  - **Double-click a line** to insert a new waypoint at the cursor.
  - **Double-click a waypoint** to delete it.
  - **Right-click a line or waypoint** for a context menu: add/delete node, reset route to auto, edit relationship, delete relationship.
  - **Double-click a relationship label** to open the relationship editor.
  - Press **`Escape`** to cancel an active drag or close the context menu.
  - Running Auto-Layout clears manual `waypoints` as part of a single undoable bulk action.
- **Smooth 60 FPS canvas controls:**
  - **LMB drag on empty canvas** pans the view (`Shift` / `Ctrl` / `Cmd` + LMB drag for marquee selection).
  - **MMB drag** or **`Space` + LMB drag** pans anywhere (including over tables).
  - **RMB** is reserved for context menus.
  - Full 2D trackpad swipe panning, cursor-anchored pinch / `Ctrl/Cmd + wheel` zoom, `Shift + wheel` horizontal scroll.
  - Scoped macOS back/forward swipe protection (active on `#canvas` and at edges of horizontally scrollable UI such as sidebar tabs).
  - Low-zoom LOD simplification (`zoom < 0.28`) and deterministic portal field-summary tooltips that dismiss immediately on scroll, drag, pointer exit, or `Escape`.

## Quick Start

```bash
cp .env.example .env
# Edit .env (set JWT_SECRET, BOOTSTRAP_ADMIN_EMAIL, BOOTSTRAP_ADMIN_PASSWORD)
docker compose up -d --build
```

Default `.env.example` bootstrap admin:
- `admin@local.dev` / `admin12345`

## Environment Variables

| Variable | Default (`.env.example`) | Description |
| --- | --- | --- |
| `APP_URL` | `http://localhost:3000` | Public browser URL of the app |
| `APP_PORT` | `3000` | Host port mapped to Nginx (`8080` in container) |
| `MCP_PORT` | `8090` | Host port mapped to MCP server (`8000` in container) |
| `POSTGRES_PORT` | `5433` | Host port mapped to PostgreSQL (`127.0.0.1` only) |
| `POSTGRES_DB` | `drawdb` | PostgreSQL database name |
| `POSTGRES_USER` | `drawdb` | PostgreSQL user |
| `POSTGRES_PASSWORD` | `drawdb` | PostgreSQL password |
| `JWT_SECRET` | *(change in prod)* | Secret used to sign access/refresh JWTs |
| `API_KEY_PEPPER` | *(empty)* | Optional server pepper for API key hashing |
| `COOKIE_SECURE` | `false` | Set `true` behind HTTPS |
| `TRUST_PROXY` | `true` | Trust reverse proxy headers |
| `BOOTSTRAP_ADMIN_EMAIL` | `admin@local.dev` | Initial admin email (only when `users` is empty) |
| `BOOTSTRAP_ADMIN_PASSWORD` | `admin12345` | Initial admin password |
| `BOOTSTRAP_ADMIN_NAME` | `Admin` | Initial admin display name |
| `OIDC_ENABLED` | `false` | Enable corporate OIDC/Keycloak SSO |
| `OIDC_PROVIDER_NAME` | `Keycloak` | Button label on the login page |
| `OIDC_ISSUER_URL` | *(empty)* | Browser-facing OIDC issuer URL |
| `OIDC_DISCOVERY_URL` | *(empty)* | Optional internal Docker URL for backend OIDC discovery |
| `OIDC_CLIENT_ID` | `drawdb` | OIDC client ID |
| `OIDC_CLIENT_SECRET` | *(empty)* | OIDC client secret |
| `OIDC_REDIRECT_URI` | `http://localhost:3000/api/auth/oidc/callback` | OIDC callback URL |
| `OIDC_SCOPES` | `openid profile email` | Requested OIDC scopes |
| `OIDC_ADMIN_GROUPS` | `admins,drawdb-admins` | Groups/roles granting drawDB `admin` role |
| `OIDC_GROUPS_CLAIM` | `groups` | JWT/userinfo claim containing group list |
| `OIDC_AUTO_PROVISION` | `true` | Automatically create users on first SSO login |
| `OIDC_SYNC_ROLES` | `false` | Re-sync `admin`/`user` role on subsequent SSO logins |
| `DRAWDB_API_KEY` | *(empty)* | Optional default API key for MCP server |

## Corporate Keycloak SSO

Configure your `.env`:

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

### Local Keycloak Test Setup

```bash
docker compose -f compose.oidc.yml up -d
# Then enable OIDC in .env with:
# OIDC_ISSUER_URL=http://localhost:8080/realms/drawdb
# OIDC_DISCOVERY_URL=http://keycloak:8080/realms/drawdb
# OIDC_CLIENT_SECRET=drawdb-dev-secret
```

Pre-imported realm test accounts:
- `sso-admin@local.dev` / `admin12345` (group `admins` → drawDB `admin`)
- `sso-user@local.dev` / `user12345` (group `users` → drawDB `user`)
- Keycloak Admin Console: `http://localhost:8080/admin` (`admin` / `admin`)

## MCP Server (AI Agents)

1. Open **API Keys & MCP** in the app and create a `ddb_...` key.
2. Add the server to your MCP client config (Claude Code, Cursor, Antigravity, etc.):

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

### Available MCP Tools

| Tool | Description |
| --- | --- |
| `list_workspaces` | List accessible workspaces |
| `list_diagrams` | List diagrams in a workspace |
| `get_diagram` | Fetch full diagram JSON |
| `get_diagram_summary` | Fetch compact summary of tables and relationships |
| `create_diagram` | Create a new diagram in a workspace |
| `update_diagram_document` | Replace/update a diagram document (broadcasts live) |
| `upsert_table` | Create or update a table |
| `delete_table` | Delete a table and its attached relationships |
| `add_relationship` | Create a foreign key relationship |
| `delete_relationship` | Delete a relationship |
| `auto_layout_diagram` | Run `SMART_2D` / `RIGHT` / `DOWN` layout and broadcast live |
| `export_diagram_sql` | Export diagram as SQL DDL |
| `delete_diagram` | Delete a diagram permanently |

## Local Development & Verification

```bash
# Frontend dev server / production build
npm install --legacy-peer-deps
npm run dev
npm run build

# Backend syntax check
cd server && npm run check

# Rebuild specific containers after code changes
docker compose up -d --build frontend
docker compose up -d --build backend frontend
```
