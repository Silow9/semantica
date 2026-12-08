"""Query node-bound databases/Cube during natural reasoning with strict context budgets."""

from __future__ import annotations

import asyncio
import json
from typing import Any

from fastapi import HTTPException, Request

from .cube_client import BINDING_PROPERTY, validate_binding
from .routes.node_data import _attach_sql_connection, get_cube_client, run_view_query
from .session import GraphSession

MAX_DATA_VIEWS = 4
MAX_DISPLAY_ROWS = 20
MAX_DISPLAY_COLUMNS = 20
MAX_DISPLAY_CELL_CHARS = 200
MAX_PROMPT_ROWS = 10
MAX_PROMPT_COLUMNS = 12
MAX_PROMPT_CELL_CHARS = 60
MAX_PROMPT_DATA_CHARS = 4000
MAX_ERROR_CHARS = 240
QUERY_TIMEOUT_SECONDS = 15.0

_GENERIC_NODE_TYPES = {"", "entity", "node", "thing"}
_PROMPT_HEADER = (
    "Queried node data (live query results from node-bound data sources; "
    "may be truncated to fit context budget):"
)


def _mentioned(haystack: str, *parts: object) -> bool:
    for part in parts:
        text = " ".join(str(part or "").split())
        if len(text) >= 2 and text.casefold() in haystack:
            return True
    return False


def _raw_binding(node: Any) -> Any:
    props = getattr(node, "properties", None)
    if isinstance(props, dict) and props.get(BINDING_PROPERTY) is not None:
        return props.get(BINDING_PROPERTY)
    meta = getattr(node, "metadata", None)
    if isinstance(meta, dict) and meta.get(BINDING_PROPERTY) is not None:
        return meta.get(BINDING_PROPERTY)
    return None


def _node_label(node_id: str, node: Any) -> str:
    content = " ".join(str(getattr(node, "content", "") or "").split())
    return content[:120] if content else node_id


def _view_caption(source: str, view: dict[str, Any]) -> str:
    if source == "sql":
        return str(view.get("table") or view.get("label") or view.get("id") or "SQL")
    return str(view.get("label") or view.get("id") or "")


def select_bound_views(
    session: GraphSession,
    question: str,
    *,
    max_views: int = MAX_DATA_VIEWS,
) -> list[dict[str, Any]]:
    """Pick the most relevant node data views to query, capped at *max_views*."""
    nodes = session.graph.nodes
    haystack = " ".join(str(question or "").split()).casefold()

    mentioned_neighbors: set[str] = set()
    if haystack:
        mentioned_ids = {
            str(node_id)
            for node_id, node in nodes.items()
            if _mentioned(haystack, node_id, getattr(node, "content", ""))
        }
        if mentioned_ids:
            for edge in session.graph.edges:
                src, dst = str(edge.source_id), str(edge.target_id)
                if src in mentioned_ids:
                    mentioned_neighbors.add(dst)
                if dst in mentioned_ids:
                    mentioned_neighbors.add(src)

    candidates: list[tuple[int, int, dict[str, Any]]] = []
    for index, (node_id, node) in enumerate(nodes.items()):
        raw = _raw_binding(node)
        if raw is None:
            continue
        try:
            binding = validate_binding(raw)
        except ValueError:
            continue
        views = binding.get("views") or []
        if not views:
            continue

        score = 0
        if haystack:
            node_type = str(getattr(node, "node_type", "") or "")
            if _mentioned(haystack, node_id, getattr(node, "content", "")):
                score += 4
            elif node_type.casefold() not in _GENERIC_NODE_TYPES and _mentioned(haystack, node_type):
                score += 2
            elif str(node_id) in mentioned_neighbors:
                score += 1
            if any(_mentioned(haystack, view.get("label"), view.get("table")) for view in views):
                score += 3

        candidates.append((score, index, {
            "node_id": str(node_id),
            "node_label": _node_label(str(node_id), node),
            "binding": binding,
        }))

    if not candidates:
        return []

    has_relevant = any(score > 0 for score, _, _ in candidates)
    filtered = [item for item in candidates if item[0] > 0] if has_relevant else candidates
    filtered.sort(key=lambda item: (-item[0], item[1]))

    selected: list[dict[str, Any]] = []
    for _, _, entry in filtered:
        binding = entry["binding"]
        source = str(binding.get("source") or "cube")
        views = list(binding.get("views") or [])
        if haystack and len(views) > 1:
            views.sort(key=lambda view: 0 if _mentioned(haystack, view.get("label"), view.get("table")) else 1)
        for view in views:
            selected.append({
                "node_id": entry["node_id"],
                "node_label": entry["node_label"],
                "source": source,
                "binding": binding,
                "view": view,
                "view_id": str(view.get("id") or ""),
                "view_label": _view_caption(source, view),
            })
            if len(selected) >= max_views:
                return selected
    return selected


def _clip_display_value(value: Any, max_chars: int = MAX_DISPLAY_CELL_CHARS) -> Any:
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        return value if len(value) <= max_chars else value[: max_chars - 1] + "…"
    text = json.dumps(value, ensure_ascii=False, default=str)
    return text if len(text) <= max_chars else text[: max_chars - 1] + "…"


def _error_message(exc: Exception) -> str:
    if isinstance(exc, HTTPException):
        detail = exc.detail
        if isinstance(detail, dict):
            text = str(detail.get("message") or detail.get("code") or "Query failed")
        else:
            text = str(detail or "Query failed")
    elif isinstance(exc, asyncio.TimeoutError):
        text = f"Query timed out after {int(QUERY_TIMEOUT_SECONDS)}s."
    else:
        text = str(exc) or exc.__class__.__name__
    text = " ".join(text.split())
    return text[:MAX_ERROR_CHARS]


async def _query_one_target(
    request: Request,
    session: GraphSession,
    target: dict[str, Any],
    *,
    display_row_limit: int,
    timeout: float,
) -> dict[str, Any]:
    base = {
        "node_id": target["node_id"],
        "node_label": target["node_label"],
        "source": target["source"],
        "view_id": target["view_id"],
        "view_label": target["view_label"],
        "columns": [],
        "rows": [],
        "row_count": 0,
        "limit": display_row_limit,
        "truncated": False,
        "prompt_row_count": 0,
        "prompt_truncated": False,
        "error": "",
    }
    try:
        binding = _attach_sql_connection(request, session, target["node_id"], target["binding"])
        cube = get_cube_client(request)
        columns, rows, limit, truncated = await asyncio.wait_for(
            run_view_query(
                binding or {},
                target["view"],
                cube,
                row_limit=display_row_limit,
                probe_extra=True,
            ),
            timeout=timeout,
        )
    except Exception as exc:
        base["error"] = _error_message(exc)
        return base

    clipped_columns = [
        {
            "key": str(col.get("key") or ""),
            "title": str(col.get("title") or col.get("key") or ""),
            "type": str(col.get("type") or "string"),
        }
        for col in columns[:MAX_DISPLAY_COLUMNS]
    ]
    kept_keys = [col["key"] for col in clipped_columns]
    clipped_rows = [
        {key: _clip_display_value(row.get(key)) for key in kept_keys}
        for row in rows[:display_row_limit]
        if isinstance(row, dict)
    ]
    return {
        **base,
        "columns": clipped_columns,
        "rows": clipped_rows,
        "row_count": len(clipped_rows),
        "limit": limit,
        "truncated": bool(truncated or len(columns) > MAX_DISPLAY_COLUMNS),
    }


async def query_reasoning_node_data(
    request: Request,
    session: GraphSession,
    question: str,
    *,
    max_views: int = MAX_DATA_VIEWS,
    display_row_limit: int = MAX_DISPLAY_ROWS,
    timeout: float = QUERY_TIMEOUT_SECONDS,
) -> list[dict[str, Any]]:
    """Query relevant bound node views concurrently and return sanitized results."""
    targets = select_bound_views(session, question, max_views=max_views)
    if not targets:
        return []
    return list(
        await asyncio.gather(
            *(
                _query_one_target(
                    request,
                    session,
                    target,
                    display_row_limit=display_row_limit,
                    timeout=timeout,
                )
                for target in targets
            )
        )
    )


def _prompt_cell(value: Any, max_chars: int) -> str:
    if value is None:
        return ""
    if isinstance(value, (dict, list)):
        text = json.dumps(value, ensure_ascii=False, default=str)
    else:
        text = str(value)
    text = " ".join(text.split()).replace("|", "/")
    if len(text) <= max_chars:
        return text
    return text[: max(1, max_chars - 1)] + "…"


def format_node_data_for_prompt(
    items: list[dict[str, Any]],
    *,
    max_chars: int = MAX_PROMPT_DATA_CHARS,
    max_rows: int = MAX_PROMPT_ROWS,
    max_cols: int = MAX_PROMPT_COLUMNS,
    max_cell_chars: int = MAX_PROMPT_CELL_CHARS,
) -> str:
    """Format queried node data into a compact block strictly bounded by *max_chars*."""
    if not items or max_chars <= len(_PROMPT_HEADER) + 20:
        for item in items:
            item["prompt_row_count"] = 0
            item["prompt_truncated"] = bool(item.get("rows"))
        return ""

    blocks: list[str] = [_PROMPT_HEADER]
    used_chars = len(_PROMPT_HEADER)

    for index, item in enumerate(items):
        remaining_items = len(items) - index
        remaining_budget = max_chars - used_chars - 2  # separator "\n\n"
        if remaining_budget < 80:
            item["prompt_row_count"] = 0
            item["prompt_truncated"] = True
            continue

        # Reserve a fair slice per remaining item so the first table cannot starve later ones.
        item_budget = max(remaining_budget // remaining_items, min(remaining_budget, 240))

        node_id = item.get("node_id", "")
        node_label = item.get("node_label") or node_id
        view_label = item.get("view_label") or item.get("view_id") or ""
        source = item.get("source") or "sql"
        error = str(item.get("error") or "").strip()

        if error:
            line = f"[Node: {node_label} (id={node_id}) | View: {view_label} | Source: {source} | Query failed: {error[:140]}]"
            line = line[:remaining_budget]
            blocks.append(line)
            used_chars += 2 + len(line)
            item["prompt_row_count"] = 0
            item["prompt_truncated"] = False
            continue

        columns = list(item.get("columns") or [])
        rows = list(item.get("rows") or [])
        if not rows:
            line = f"[Node: {node_label} (id={node_id}) | View: {view_label} | Source: {source} | Rows: 0]"
            line = line[:remaining_budget]
            blocks.append(line)
            used_chars += 2 + len(line)
            item["prompt_row_count"] = 0
            item["prompt_truncated"] = False
            continue

        used_cols = columns[:max_cols]
        col_truncated = len(columns) > len(used_cols)
        col_keys = [col["key"] for col in used_cols]
        col_titles = [_prompt_cell(col.get("title") or col["key"], max_cell_chars) for col in used_cols]
        cols_line = "Columns: " + " | ".join(col_titles)
        if col_truncated:
            cols_line += f" | (+{len(columns) - len(used_cols)} cols omitted)"

        formatted_rows: list[str] = []
        # Reserve room for the worst-case header line + columns line.
        header_template = (
            f"[Node: {node_label} (id={node_id}) | View: {view_label} | Source: {source} "
            f"| Rows shown: {len(rows)}/{len(rows)} (truncated for context)]"
        )
        block_chars = len(header_template) + 1 + len(cols_line)
        if block_chars > item_budget:
            # Shrink columns line if needed to still fit inside remaining budget.
            allowed_cols_len = max(40, item_budget - len(header_template) - 1)
            cols_line = cols_line[:allowed_cols_len]
            block_chars = len(header_template) + 1 + len(cols_line)

        for row in rows[:max_rows]:
            row_line = " | ".join(_prompt_cell(row.get(key), max_cell_chars) for key in col_keys)
            if block_chars + 1 + len(row_line) > item_budget:
                break
            formatted_rows.append(row_line)
            block_chars += 1 + len(row_line)

        prompt_truncated = bool(
            item.get("truncated")
            or col_truncated
            or len(formatted_rows) < len(rows)
        )
        tag = " (truncated for context)" if prompt_truncated else ""
        header = (
            f"[Node: {node_label} (id={node_id}) | View: {view_label} | Source: {source} "
            f"| Rows shown: {len(formatted_rows)}/{len(rows)}{tag}]"
        )
        block = "\n".join([header, cols_line, *formatted_rows])
        if len(block) > remaining_budget:
            block = block[:remaining_budget]
        blocks.append(block)
        used_chars += 2 + len(block)
        item["prompt_row_count"] = len(formatted_rows)
        item["prompt_truncated"] = prompt_truncated

    if len(blocks) <= 1:
        return ""
    text = "\n\n".join(blocks)
    return text[:max_chars]
