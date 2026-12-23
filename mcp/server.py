"""Lightweight Python MCP server for self-hosted collaborative drawDB."""

from __future__ import annotations

import os
import uuid
from typing import Any

import httpx
from mcp.server.fastmcp import Context, FastMCP
from starlette.responses import JSONResponse

DRAWDB_API_URL = os.getenv("DRAWDB_API_URL", "http://backend:3000").rstrip("/")
DEFAULT_API_KEY = os.getenv("DRAWDB_API_KEY", "").strip()
MCP_HOST = os.getenv("MCP_HOST", "0.0.0.0")
MCP_PORT = int(os.getenv("MCP_PORT", "8000"))
MCP_TRANSPORT = os.getenv("MCP_TRANSPORT", "streamable-http").strip().lower()

mcp = FastMCP(
    "drawdb-mcp",
    host=MCP_HOST,
    port=MCP_PORT,
    stateless_http=True,
    json_response=True,
)


@mcp.custom_route("/health", methods=["GET"])
async def health(_request):
    return JSONResponse({"status": "ok"})


def _get_auth_header(ctx: Context | None) -> str:
    """Resolve Authorization header from the incoming HTTP request or env fallback."""
    if ctx is not None:
        try:
            req_ctx = ctx.request_context
            request = getattr(req_ctx, "request", None)
            if request is not None:
                headers = getattr(request, "headers", None)
                if headers is not None:
                    auth = headers.get("authorization") or headers.get("Authorization")
                    if auth and str(auth).strip():
                        return str(auth).strip()
                    x_api_key = headers.get("x-api-key") or headers.get("X-API-Key")
                    if x_api_key and str(x_api_key).strip():
                        return f"Bearer {str(x_api_key).strip()}"
        except Exception:
            pass

    if DEFAULT_API_KEY:
        if DEFAULT_API_KEY.lower().startswith("bearer "):
            return DEFAULT_API_KEY
        return f"Bearer {DEFAULT_API_KEY}"

    raise ValueError(
        "Missing Authorization header. Pass 'Authorization: Bearer ddb_...' "
        "in your MCP client config or set DRAWDB_API_KEY env var."
    )


async def _api_request(
    ctx: Context | None,
    method: str,
    path: str,
    *,
    json: dict[str, Any] | None = None,
    params: dict[str, Any] | None = None,
) -> Any:
    headers = {"Authorization": _get_auth_header(ctx)}
    if json is not None:
        headers["Content-Type"] = "application/json"

    async with httpx.AsyncClient(base_url=DRAWDB_API_URL, timeout=30.0) as client:
        response = await client.request(
            method, path, headers=headers, json=json, params=params
        )

    if response.status_code == 204:
        return {"ok": True}

    try:
        data = response.json()
    except Exception:
        data = {"error": response.text}

    if response.status_code >= 400:
        msg = data.get("error") if isinstance(data, dict) else str(data)
        raise RuntimeError(f"drawDB API {response.status_code}: {msg}")

    return data


def _new_id() -> str:
    return uuid.uuid4().hex[:16]


def _normalize_field(raw: dict[str, Any], existing_id: str | int | None = None) -> dict[str, Any]:
    name = str(raw.get("name", "")).strip()
    if not name:
        raise ValueError("Each field must have a non-empty 'name'.")
    field_type = str(raw.get("type", "VARCHAR")).strip().upper()
    primary = bool(raw.get("primary", False))
    field: dict[str, Any] = {
        "id": raw.get("id") if raw.get("id") is not None else (existing_id or _new_id()),
        "name": name,
        "type": field_type,
        "default": "" if raw.get("default") is None else raw.get("default"),
        "check": str(raw.get("check", "") or ""),
        "primary": primary,
        "unique": bool(raw.get("unique", primary)),
        "notNull": bool(raw.get("notNull", primary)),
        "increment": bool(raw.get("increment", False)),
        "comment": str(raw.get("comment", "") or ""),
    }
    if raw.get("size") is not None:
        field["size"] = raw["size"]
    if isinstance(raw.get("values"), list):
        field["values"] = [str(v) for v in raw["values"]]
    return field


def _auto_table_position(tables: list[dict[str, Any]]) -> tuple[float, float]:
    idx = len(tables)
    cols = 4
    col = idx % cols
    row = idx // cols
    return float(80 + col * 300), float(80 + row * 280)


def _normalize_table(
    raw: dict[str, Any],
    existing_tables: list[dict[str, Any]],
) -> dict[str, Any]:
    name = str(raw.get("name", "")).strip()
    if not name:
        raise ValueError("Each table must have a non-empty 'name'.")
    x = raw.get("x")
    y = raw.get("y")
    if x is None or y is None:
        auto_x, auto_y = _auto_table_position(existing_tables)
        x = auto_x if x is None else float(x)
        y = auto_y if y is None else float(y)
    fields = [_normalize_field(f) for f in (raw.get("fields") or [])]
    indices = raw.get("indices") if isinstance(raw.get("indices"), list) else []
    color = str(raw.get("color") or "#175e7a")
    if not color.startswith("#") or len(color) != 7:
        color = "#175e7a"
    return {
        "id": raw.get("id") if raw.get("id") is not None else _new_id(),
        "name": name,
        "x": float(x),
        "y": float(y),
        "fields": fields,
        "comment": str(raw.get("comment", "") or ""),
        "indices": indices,
        "color": color,
    }


def _empty_document(database: str = "postgresql") -> dict[str, Any]:
    doc: dict[str, Any] = {
        "database": database,
        "tables": [],
        "references": [],
        "notes": [],
        "areas": [],
        "pan": {"x": 0, "y": 0},
        "zoom": 1,
    }
    if database == "postgresql":
        doc["enums"] = []
        doc["types"] = []
    elif database == "generic":
        doc["types"] = []
    return doc


def _find_table(document: dict[str, Any], name_or_id: str) -> dict[str, Any] | None:
    needle = str(name_or_id).strip().lower()
    for table in document.get("tables") or []:
        if str(table.get("id")) == str(name_or_id) or str(table.get("name", "")).lower() == needle:
            return table
    return None


def _find_field(table: dict[str, Any], name_or_id: str) -> dict[str, Any] | None:
    needle = str(name_or_id).strip().lower()
    for field in table.get("fields") or []:
        if str(field.get("id")) == str(name_or_id) or str(field.get("name", "")).lower() == needle:
            return field
    return None


def _get_references(document: dict[str, Any]) -> list[dict[str, Any]]:
    refs = document.get("references")
    if isinstance(refs, list):
        return refs
    rels = document.get("relationships")
    if isinstance(rels, list):
        return rels
    return []


@mcp.tool()
async def list_workspaces(ctx: Context) -> dict[str, Any]:
    """List workspaces accessible to the authenticated user/API key."""
    return await _api_request(ctx, "GET", "/api/workspaces")


@mcp.tool()
async def list_diagrams(
    ctx: Context,
    workspace_id: str | None = None,
) -> dict[str, Any]:
    """List accessible diagrams, optionally filtered by workspace_id."""
    params = {"workspaceId": workspace_id} if workspace_id else None
    return await _api_request(ctx, "GET", "/api/diagrams", params=params)


@mcp.tool()
async def get_diagram(ctx: Context, diagram_id: str) -> dict[str, Any]:
    """Fetch the full JSON diagram including document, tables, references, and version."""
    return await _api_request(ctx, "GET", f"/api/diagrams/{diagram_id}")


@mcp.tool()
async def get_diagram_summary(ctx: Context, diagram_id: str) -> str:
    """Return a concise Markdown summary of a diagram's tables, columns, and relationships."""
    diagram = await _api_request(ctx, "GET", f"/api/diagrams/{diagram_id}")
    doc = diagram.get("document") or {}
    tables = doc.get("tables") or []
    refs = _get_references(doc)

    table_by_id = {str(t.get("id")): t for t in tables}
    field_by_key: dict[tuple[str, str], dict[str, Any]] = {}
    for t in tables:
        tid = str(t.get("id"))
        for f in t.get("fields") or []:
            field_by_key[(tid, str(f.get("id")))] = f

    lines = [
        f"# {diagram.get('name')} (v{diagram.get('version')})",
        f"- **ID:** `{diagram.get('id')}`",
        f"- **Workspace ID:** `{diagram.get('workspace_id')}`",
        f"- **Database:** `{doc.get('database', 'postgresql')}`",
        f"- **Tables:** {len(tables)}",
        f"- **Relationships:** {len(refs)}",
        "",
    ]

    for t in tables:
        lines.append(f"## Table `{t.get('name')}`")
        if t.get("comment"):
            lines.append(f"_{t['comment']}_")
        for f in t.get("fields") or []:
            flags = []
            if f.get("primary"):
                flags.append("PK")
            if f.get("unique") and not f.get("primary"):
                flags.append("UNIQUE")
            if f.get("notNull") and not f.get("primary"):
                flags.append("NOT NULL")
            if f.get("increment"):
                flags.append("AUTO_INC")
            size = f"({f['size']})" if f.get("size") else ""
            suffix = f" [{' '.join(flags)}]" if flags else ""
            comment = f" -- {f['comment']}" if f.get("comment") else ""
            lines.append(f"- `{f.get('name')}`: `{f.get('type')}{size}`{suffix}{comment}")
        lines.append("")

    if refs:
        lines.append("## Relationships")
        for r in refs:
            st = table_by_id.get(str(r.get("startTableId")), {})
            et = table_by_id.get(str(r.get("endTableId")), {})
            sf = field_by_key.get((str(r.get("startTableId")), str(r.get("startFieldId"))), {})
            ef = field_by_key.get((str(r.get("endTableId")), str(r.get("endFieldId"))), {})
            lines.append(
                f"- `{r.get('name', 'fk')}`: `{st.get('name', '?')}.{sf.get('name', '?')}` "
                f"-> `{et.get('name', '?')}.{ef.get('name', '?')}` "
                f"({r.get('cardinality', 'one_to_many')})"
            )

    return "\n".join(lines).strip()


@mcp.tool()
async def create_diagram(
    ctx: Context,
    workspace_id: str,
    name: str,
    database: str = "postgresql",
    tables: list[dict[str, Any]] | None = None,
    references: list[dict[str, Any]] | None = None,
    notes: list[dict[str, Any]] | None = None,
    areas: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Create a new diagram inside a workspace."""
    doc = _empty_document(database)
    built_tables: list[dict[str, Any]] = []
    for raw_table in tables or []:
        built_tables.append(_normalize_table(raw_table, built_tables))
    doc["tables"] = built_tables
    doc["references"] = references or []
    doc["notes"] = notes or []
    doc["areas"] = areas or []
    return await _api_request(
        ctx,
        "POST",
        "/api/diagrams",
        json={"workspaceId": workspace_id, "name": name, "document": doc},
    )


@mcp.tool()
async def update_diagram_document(
    ctx: Context,
    diagram_id: str,
    document: dict[str, Any],
    name: str | None = None,
    base_version: int | None = None,
) -> dict[str, Any]:
    """Replace a diagram document snapshot and broadcast updates live to connected browsers."""
    current = await _api_request(ctx, "GET", f"/api/diagrams/{diagram_id}")
    version = current["version"] if base_version is None else base_version
    return await _api_request(
        ctx,
        "PUT",
        f"/api/diagrams/{diagram_id}",
        json={
            "name": name if name is not None else current["name"],
            "document": document,
            "baseVersion": version,
        },
    )


@mcp.tool()
async def upsert_table(
    ctx: Context,
    diagram_id: str,
    table_name: str,
    fields: list[dict[str, Any]],
    comment: str = "",
    color: str = "#175e7a",
    x: float | None = None,
    y: float | None = None,
    indices: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Create or update a table by name, preserving ID/position and live-broadcasting the change."""
    diagram = await _api_request(ctx, "GET", f"/api/diagrams/{diagram_id}")
    doc = dict(diagram.get("document") or _empty_document())
    tables = list(doc.get("tables") or [])

    existing = _find_table(doc, table_name)
    if existing:
        existing_fields_by_name = {
            str(f.get("name", "")).lower(): f for f in (existing.get("fields") or [])
        }
        normalized_fields = [
            _normalize_field(
                f,
                existing_id=existing_fields_by_name.get(
                    str(f.get("name", "")).strip().lower(), {}
                ).get("id"),
            )
            for f in fields
        ]
        updated_table = {
            **existing,
            "name": table_name.strip(),
            "fields": normalized_fields,
            "comment": comment if comment != "" else existing.get("comment", ""),
            "color": color if color.startswith("#") and len(color) == 7 else existing.get("color", "#175e7a"),
            "x": float(x) if x is not None else existing.get("x", 100),
            "y": float(y) if y is not None else existing.get("y", 100),
            "indices": indices if indices is not None else existing.get("indices", []),
        }
        tables = [
            updated_table if str(t.get("id")) == str(existing.get("id")) else t
            for t in tables
        ]
        action = "updated"
        target_table = updated_table
    else:
        target_table = _normalize_table(
            {
                "name": table_name,
                "fields": fields,
                "comment": comment,
                "color": color,
                "x": x,
                "y": y,
                "indices": indices or [],
            },
            tables,
        )
        tables.append(target_table)
        action = "created"

    doc["tables"] = tables
    if "references" not in doc:
        doc["references"] = _get_references(doc)

    updated = await _api_request(
        ctx,
        "PUT",
        f"/api/diagrams/{diagram_id}",
        json={
            "name": diagram["name"],
            "document": doc,
            "baseVersion": diagram["version"],
        },
    )
    return {
        "action": action,
        "table": target_table,
        "diagramId": updated["id"],
        "version": updated["version"],
    }


@mcp.tool()
async def delete_table(
    ctx: Context,
    diagram_id: str,
    table_name: str,
) -> dict[str, Any]:
    """Delete a table by name or ID and clean up any references pointing to or from it."""
    diagram = await _api_request(ctx, "GET", f"/api/diagrams/{diagram_id}")
    doc = dict(diagram.get("document") or {})
    target = _find_table(doc, table_name)
    if not target:
        raise ValueError(f"Table '{table_name}' not found in diagram '{diagram_id}'.")

    tid = str(target.get("id"))
    doc["tables"] = [t for t in (doc.get("tables") or []) if str(t.get("id")) != tid]
    doc["references"] = [
        r
        for r in _get_references(doc)
        if str(r.get("startTableId")) != tid and str(r.get("endTableId")) != tid
    ]
    updated = await _api_request(
        ctx,
        "PUT",
        f"/api/diagrams/{diagram_id}",
        json={
            "name": diagram["name"],
            "document": doc,
            "baseVersion": diagram["version"],
        },
    )
    return {"deleted": target.get("name"), "version": updated["version"]}


@mcp.tool()
async def add_relationship(
    ctx: Context,
    diagram_id: str,
    start_table: str,
    start_field: str,
    end_table: str,
    end_field: str,
    cardinality: str = "one_to_many",
    name: str | None = None,
    update_constraint: str = "No action",
    delete_constraint: str = "No action",
) -> dict[str, Any]:
    """Add a foreign-key relationship between two tables/fields by name."""
    diagram = await _api_request(ctx, "GET", f"/api/diagrams/{diagram_id}")
    doc = dict(diagram.get("document") or {})

    st = _find_table(doc, start_table)
    et = _find_table(doc, end_table)
    if not st:
        raise ValueError(f"Start table '{start_table}' not found.")
    if not et:
        raise ValueError(f"End table '{end_table}' not found.")

    sf = _find_field(st, start_field)
    ef = _find_field(et, end_field)
    if not sf:
        raise ValueError(f"Field '{start_field}' not found on table '{st['name']}'.")
    if not ef:
        raise ValueError(f"Field '{end_field}' not found on table '{et['name']}'.")

    allowed_cardinalities = {"one_to_one", "one_to_many", "many_to_one"}
    if cardinality not in allowed_cardinalities:
        raise ValueError(f"cardinality must be one of {sorted(allowed_cardinalities)}.")

    rel = {
        "id": _new_id(),
        "name": name or f"fk_{st['name']}_{sf['name']}_{et['name']}_{ef['name']}",
        "startTableId": st["id"],
        "startFieldId": sf["id"],
        "endTableId": et["id"],
        "endFieldId": ef["id"],
        "cardinality": cardinality,
        "updateConstraint": update_constraint,
        "deleteConstraint": delete_constraint,
    }
    refs = list(_get_references(doc))
    refs.append(rel)
    doc["references"] = refs

    updated = await _api_request(
        ctx,
        "PUT",
        f"/api/diagrams/{diagram_id}",
        json={
            "name": diagram["name"],
            "document": doc,
            "baseVersion": diagram["version"],
        },
    )
    return {"relationship": rel, "version": updated["version"]}


@mcp.tool()
async def delete_relationship(
    ctx: Context,
    diagram_id: str,
    relationship_name: str,
) -> dict[str, Any]:
    """Delete a relationship by name or ID."""
    diagram = await _api_request(ctx, "GET", f"/api/diagrams/{diagram_id}")
    doc = dict(diagram.get("document") or {})
    needle = str(relationship_name).strip().lower()
    refs = _get_references(doc)
    remaining = [
        r
        for r in refs
        if str(r.get("id")) != str(relationship_name)
        and str(r.get("name", "")).lower() != needle
    ]
    if len(remaining) == len(refs):
        raise ValueError(f"Relationship '{relationship_name}' not found.")
    doc["references"] = remaining
    updated = await _api_request(
        ctx,
        "PUT",
        f"/api/diagrams/{diagram_id}",
        json={
            "name": diagram["name"],
            "document": doc,
            "baseVersion": diagram["version"],
        },
    )
    return {"deleted": relationship_name, "version": updated["version"]}


@mcp.tool()
async def export_diagram_sql(ctx: Context, diagram_id: str) -> str:
    """Generate SQL DDL (CREATE TABLE and FOREIGN KEY statements) for a diagram."""
    diagram = await _api_request(ctx, "GET", f"/api/diagrams/{diagram_id}")
    doc = diagram.get("document") or {}
    tables = doc.get("tables") or []
    refs = _get_references(doc)

    table_by_id = {str(t.get("id")): t for t in tables}
    field_by_key = {
        (str(t.get("id")), str(f.get("id"))): f
        for t in tables
        for f in (t.get("fields") or [])
    }

    statements: list[str] = []
    for t in tables:
        col_lines: list[str] = []
        pks: list[str] = []
        for f in t.get("fields") or []:
            ftype = f.get("type", "VARCHAR")
            if f.get("size"):
                ftype = f"{ftype}({f['size']})"
            parts = [f'  "{f["name"]}" {ftype}']
            if f.get("notNull") or f.get("primary"):
                parts.append("NOT NULL")
            if f.get("unique") and not f.get("primary"):
                parts.append("UNIQUE")
            if f.get("default") not in (None, ""):
                parts.append(f"DEFAULT {f['default']}")
            col_lines.append(" ".join(parts))
            if f.get("primary"):
                pks.append(f'"{f["name"]}"')
        if pks:
            col_lines.append(f'  PRIMARY KEY ({", ".join(pks)})')
        statements.append(
            f'CREATE TABLE "{t["name"]}" (\n' + ",\n".join(col_lines) + "\n);"
        )

    for r in refs:
        st = table_by_id.get(str(r.get("startTableId")))
        et = table_by_id.get(str(r.get("endTableId")))
        sf = field_by_key.get((str(r.get("startTableId")), str(r.get("startFieldId"))))
        ef = field_by_key.get((str(r.get("endTableId")), str(r.get("endFieldId"))))
        if not (st and et and sf and ef):
            continue
        fk_name = r.get("name") or f"fk_{st['name']}_{sf['name']}"
        clause = (
            f'ALTER TABLE "{st["name"]}" ADD CONSTRAINT "{fk_name}" '
            f'FOREIGN KEY ("{sf["name"]}") REFERENCES "{et["name"]}" ("{ef["name"]}");'
        )
        statements.append(clause)

    return "\n\n".join(statements)


def _compute_layered_layout(
    document: dict[str, Any],
    direction: str = "RIGHT",
    table_width: float = 220.0,
) -> tuple[list[dict[str, Any]], int]:
    """Compute non-overlapping layered coordinates with barycenter crossing reduction."""
    tables = list(document.get("tables") or [])
    if len(tables) <= 1:
        return tables, 0

    refs = _get_references(document)
    table_by_id: dict[str, dict[str, Any]] = {str(t.get("id")): t for t in tables}
    parents: dict[str, set[str]] = {k: set() for k in table_by_id}
    children: dict[str, set[str]] = {k: set() for k in table_by_id}
    degree: dict[str, int] = {k: 0 for k in table_by_id}

    for r in refs:
        child_k = str(r.get("startTableId"))
        parent_k = str(r.get("endTableId"))
        if child_k == parent_k or child_k not in table_by_id or parent_k not in table_by_id:
            continue
        if parent_k not in parents[child_k]:
            parents[child_k].add(parent_k)
            children[parent_k].add(child_k)
            degree[child_k] += 1
            degree[parent_k] += 1

    connected = [k for k, d in degree.items() if d > 0]
    isolated = [k for k, d in degree.items() if d == 0]

    def table_height(key: str) -> float:
        return 57.0 + len(table_by_id[key].get("fields") or []) * 37.0

    # Cycle-safe topological layering (parents placed before children)
    in_deg = {k: len(parents[k]) for k in connected}
    layer_of: dict[str, int] = {k: 0 for k in connected}
    queue = [k for k, d in in_deg.items() if d == 0]
    visited: set[str] = set()

    while len(visited) < len(connected):
        if not queue:
            unvisited = [k for k in connected if k not in visited]
            pick = min(unvisited, key=lambda k: in_deg[k])
            queue.append(pick)
        curr = queue.pop(0)
        if curr in visited:
            continue
        visited.add(curr)
        next_layer = layer_of[curr] + 1
        for ck in children[curr]:
            if ck in visited:
                continue
            if next_layer > layer_of[ck]:
                layer_of[ck] = next_layer
            in_deg[ck] -= 1
            if in_deg[ck] <= 0:
                queue.append(ck)

    layers: dict[int, list[str]] = {}
    for k in connected:
        layers.setdefault(layer_of[k], []).append(k)
    sorted_layer_ids = sorted(layers.keys())

    # 4 barycenter sweeps to reduce edge crossings
    for _ in range(4):
        for i in range(1, len(sorted_layer_ids)):
            prev_keys = layers[sorted_layer_ids[i - 1]]
            prev_pos = {k: idx for idx, k in enumerate(prev_keys)}
            curr_keys = layers[sorted_layer_ids[i]]

            def barycenter_up(k: str) -> tuple[float, str]:
                ps = [prev_pos[p] for p in parents[k] if p in prev_pos]
                return (sum(ps) / len(ps) if ps else 1e9, table_by_id[k].get("name", ""))

            curr_keys.sort(key=barycenter_up)

        for i in range(len(sorted_layer_ids) - 2, -1, -1):
            next_keys = layers[sorted_layer_ids[i + 1]]
            next_pos = {k: idx for idx, k in enumerate(next_keys)}
            curr_keys = layers[sorted_layer_ids[i]]

            def barycenter_down(k: str) -> tuple[float, str]:
                cs = [next_pos[c] for c in children[k] if c in next_pos]
                return (sum(cs) / len(cs) if cs else 1e9, table_by_id[k].get("name", ""))

            curr_keys.sort(key=barycenter_down)

    positions: dict[str, tuple[float, float]] = {}
    padding = 48.0
    is_down = str(direction).upper() == "DOWN"
    max_y = padding

    if is_down:
        cursor_y = padding
        for lid in sorted_layer_ids:
            keys = layers[lid]
            cursor_x = padding
            layer_max_h = 0.0
            for k in keys:
                h = table_height(k)
                positions[k] = (round(cursor_x), round(cursor_y))
                cursor_x += table_width + 80.0
                layer_max_h = max(layer_max_h, h)
            cursor_y += layer_max_h + 110.0
        max_y = cursor_y
    else:
        for idx, lid in enumerate(sorted_layer_ids):
            x = padding + idx * (table_width + 130.0)
            y = padding
            for k in layers[lid]:
                positions[k] = (round(x), round(y))
                y += table_height(k) + 64.0
            max_y = max(max_y, y)

    if isolated:
        cols = max(1, min(5, int(len(isolated) ** 0.5 + 0.999)))
        start_y = max_y + 60.0 if connected else padding
        col_y = [start_y] * cols
        for k in sorted(isolated, key=lambda key: table_by_id[key].get("name", "").lower()):
            best_col = min(range(cols), key=lambda c: col_y[c])
            positions[k] = (round(padding + best_col * (table_width + 80.0)), round(col_y[best_col]))
            col_y[best_col] += table_height(k) + 48.0

    updated_tables = []
    for t in tables:
        key = str(t.get("id"))
        if key in positions and not t.get("locked"):
            nx, ny = positions[key]
            updated_tables.append({**t, "x": nx, "y": ny})
        else:
            updated_tables.append(t)

    return updated_tables, len(positions)


def _table_prefix(name: str) -> str:
    parts = [p for p in str(name or "").lower().split("_") if p]
    if len(parts) < 2 or len(parts[0]) < 2:
        return ""
    return parts[0]


def _compute_smart_2d_layout(
    document: dict[str, Any],
    table_width: float = 220.0,
) -> tuple[list[dict[str, Any]], int, int]:
    """Wide DrawSQL-style 2D clustered layout: isolates super-hubs, groups domains, packs widescreen."""
    tables = list(document.get("tables") or [])
    if len(tables) <= 1:
        return tables, len(tables), 1

    refs = _get_references(document)
    table_by_id = {str(t.get("id")): t for t in tables}

    def table_height(key: str) -> float:
        return max(96.0, 57.0 + len(table_by_id[key].get("fields") or []) * 37.0)

    in_deg: dict[str, int] = {k: 0 for k in table_by_id}
    edges: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for r in refs:
        c = str(r.get("startTableId"))
        p = str(r.get("endTableId"))
        if c == p or c not in table_by_id or p not in table_by_id:
            continue
        if (p, c) not in seen:
            seen.add((p, c))
            edges.append((p, c))
            in_deg[p] += 1

    connected_all = {u for p, c in edges for u in (p, c)}
    threshold = max(12, int(len(connected_all) * 0.18))
    hubs = {k for k, d in in_deg.items() if d >= threshold}

    biz_edges = [(p, c) for p, c in edges if p not in hubs and c not in hubs]
    biz_nodes = {u for p, c in biz_edges for u in (p, c)}
    non_hub_keys = [k for k in table_by_id if k not in hubs]

    # Build weighted affinity graph for connected non-hub tables
    adj: dict[str, dict[str, float]] = {k: {} for k in non_hub_keys}
    for p, c in biz_edges:
        adj[p][c] = adj[p].get(c, 0.0) + 4.0
        adj[c][p] = adj[c].get(p, 0.0) + 4.0

    prefix_groups: dict[str, list[str]] = {}
    for k in non_hub_keys:
        pref = _table_prefix(table_by_id[k].get("name", ""))
        if pref:
            prefix_groups.setdefault(pref, []).append(k)

    for grp in prefix_groups.values():
        if 2 <= len(grp) <= 20:
            cgrp = [k for k in grp if k in biz_nodes]
            for i in range(len(cgrp)):
                for j in range(i + 1, len(cgrp)):
                    a, b = cgrp[i], cgrp[j]
                    adj[a][b] = adj[a].get(b, 0.0) + 1.5
                    adj[b][a] = adj[b].get(a, 0.0) + 1.5

    # Weighted label propagation on connected tables
    conn_sorted = sorted([k for k in non_hub_keys if k in biz_nodes], key=lambda k: table_by_id[k].get("name", "").lower())
    labels = {k: k for k in conn_sorted}
    for _ in range(15):
        changed = False
        for k in conn_sorted:
            if not adj[k]:
                continue
            weights: dict[str, float] = {}
            for nb, w in adj[k].items():
                if nb in labels:
                    weights[labels[nb]] = weights.get(labels[nb], 0.0) + w
            if not weights:
                continue
            best_lbl, best_w = labels[k], weights.get(labels[k], 0.0)
            for lbl, w in sorted(weights.items()):
                if w > best_w + 1e-6:
                    best_lbl, best_w = lbl, w
            if best_lbl != labels[k]:
                labels[k] = best_lbl
                changed = True
        if not changed:
            break

    raw_clusters: dict[str, list[str]] = {}
    for k in conn_sorted:
        raw_clusters.setdefault(labels[k], []).append(k)

    clusters: list[tuple[str, list[str]]] = []
    if hubs:
        clusters.append(("hubs", sorted(hubs)))
    for grp in sorted(raw_clusters.values(), key=len, reverse=True):
        for i in range(0, len(grp), 16):
            clusters.append(("domain", grp[i : i + 16]))

    # Group isolated tables by prefix
    iso_keys = sorted([k for k in non_hub_keys if k not in biz_nodes], key=lambda k: table_by_id[k].get("name", "").lower())
    iso_pref: dict[str, list[str]] = {}
    iso_single: list[str] = []
    for k in iso_keys:
        p = _table_prefix(table_by_id[k].get("name", ""))
        if p:
            iso_pref.setdefault(p, []).append(k)
        else:
            iso_single.append(k)
    for grp in sorted(iso_pref.values(), key=len, reverse=True):
        if len(grp) >= 2:
            for i in range(0, len(grp), 12):
                clusters.append(("isolated", grp[i : i + 12]))
        else:
            iso_single.extend(grp)
    for i in range(0, len(iso_single), 12):
        clusters.append(("isolated", iso_single[i : i + 12]))

    # Layout each cluster into clean balanced 2D columns
    laid_clusters: list[tuple[float, float, dict[str, tuple[float, float]]]] = []
    for kind, keys in clusters:
        n = len(keys)
        col_gap = 110.0 if kind == "domain" else 72.0
        row_gap = 52.0 if kind == "domain" else 48.0
        cols = 1 if n == 1 else max(2, min(4, int((n * 1.4) ** 0.5 + 0.999)))
        cols = min(cols, n)
        col_y = [0.0] * cols
        cpos: dict[str, tuple[float, float]] = {}
        for k in keys:
            best_c = min(range(cols), key=lambda c: col_y[c])
            cpos[k] = (round(best_c * (table_width + col_gap)), round(col_y[best_c]))
            col_y[best_c] += table_height(k) + row_gap
        cw = cols * table_width + max(0, cols - 1) * col_gap
        ch = max(col_y) - row_gap
        laid_clusters.append((cw, max(0.0, ch), cpos))

    cluster_gap = 150.0
    padding = 64.0
    total_area = sum((w + cluster_gap) * (h + cluster_gap) for w, h, _ in laid_clusters)
    max_cw = max((w for w, _, _ in laid_clusters), default=0.0)
    target_w = max(max_cw, (total_area * 1.65) ** 0.5)

    positions: dict[str, tuple[float, float]] = {}
    cur_x, cur_y, row_h = padding, padding, 0.0
    for cw, ch, cpos in laid_clusters:
        if cur_x > padding and cur_x + cw > target_w + padding:
            cur_x = padding
            cur_y += row_h + cluster_gap
            row_h = 0.0
        for k, (rx, ry) in cpos.items():
            positions[k] = (round(cur_x + rx), round(cur_y + ry))
        cur_x += cw + cluster_gap
        row_h = max(row_h, ch)

    updated_tables = []
    for t in tables:
        key = str(t.get("id"))
        if key in positions and not t.get("locked"):
            nx, ny = positions[key]
            updated_tables.append({**t, "x": nx, "y": ny})
        else:
            updated_tables.append(t)

    return updated_tables, len(positions), len(laid_clusters)


@mcp.tool()
async def auto_layout_diagram(
    ctx: Context,
    diagram_id: str,
    direction: str = "SMART_2D",
) -> dict[str, Any]:
    """Arrange tables cleanly (SMART_2D wide clusters default, or RIGHT / DOWN) and broadcast live."""
    diagram = await _api_request(ctx, "GET", f"/api/diagrams/{diagram_id}")
    doc = dict(diagram.get("document") or _empty_document())
    if len(doc.get("tables") or []) <= 1:
        return {"arranged": 0, "diagramId": diagram["id"], "version": diagram["version"]}

    mode = str(direction or "SMART_2D").upper()
    if mode not in {"SMART_2D", "RIGHT", "DOWN"}:
        mode = "SMART_2D"

    if mode == "SMART_2D":
        arranged_tables, count, cluster_count = _compute_smart_2d_layout(doc)
    else:
        arranged_tables, count = _compute_layered_layout(doc, direction=mode)
        cluster_count = 1
    doc["tables"] = arranged_tables

    updated = await _api_request(
        ctx,
        "PUT",
        f"/api/diagrams/{diagram_id}",
        json={
            "name": diagram["name"],
            "document": doc,
            "baseVersion": diagram["version"],
        },
    )
    return {
        "arranged": count,
        "mode": mode,
        "clusters": cluster_count,
        "diagramId": updated["id"],
        "version": updated["version"],
    }


@mcp.tool()
async def delete_diagram(ctx: Context, diagram_id: str) -> dict[str, Any]:
    """Delete a diagram permanently."""
    return await _api_request(ctx, "DELETE", f"/api/diagrams/{diagram_id}")


if __name__ == "__main__":
    if MCP_TRANSPORT == "stdio":
        mcp.run(transport="stdio")
    else:
        mcp.run(transport="streamable-http")
