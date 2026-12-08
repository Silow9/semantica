"""SQL connections for node data views, kept out of graph files."""

from __future__ import annotations

import json
import os
import threading
from pathlib import Path
from typing import Any, Optional


def resolve_node_sql_path() -> Path:
    configured = os.environ.get("SEMANTICA_DATA_DIR", "").strip()
    root = Path(configured) if configured else Path.home() / ".semantica" / "explorer"
    return root / "settings" / "node_sql.json"


class NodeSqlStore:
    """One connection per graph node, beside the other Explorer settings."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()

    def get(self, graph_id: str, node_id: str) -> Optional[dict[str, str]]:
        with self._lock:
            saved = self._read().get(graph_id, {}).get(node_id)
        if not isinstance(saved, dict):
            return None
        return {key: str(saved.get(key) or "") for key in ("db_type", "host", "port", "username", "password", "database")}

    def put(self, graph_id: str, node_id: str, connection: dict[str, Any]) -> dict[str, str]:
        password = str(connection.get("password") or "")
        with self._lock:
            data = self._read()
            graph = data.setdefault(graph_id, {})
            existing = graph.get(node_id) if isinstance(graph.get(node_id), dict) else None
            if password == "" and existing:
                password = str(existing.get("password") or "")
            saved = {
                "db_type": str(connection["db_type"]),
                "host": str(connection["host"]),
                "port": str(connection.get("port") or ""),
                "username": str(connection["username"]),
                "password": password,
                "database": str(connection["database"]),
            }
            graph[node_id] = saved
            self._write(data)
        return saved

    def delete(self, graph_id: str, node_id: str) -> None:
        with self._lock:
            data = self._read()
            graph = data.get(graph_id)
            if not isinstance(graph, dict) or node_id not in graph:
                return
            graph.pop(node_id, None)
            if not graph:
                data.pop(graph_id, None)
            self._write(data)

    def _read(self) -> dict[str, Any]:
        if not self.path.is_file():
            return {}
        loaded = json.loads(self.path.read_text(encoding="utf-8"))
        return loaded if isinstance(loaded, dict) else {}

    def _write(self, data: dict[str, Any]) -> None:
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(self.path)
