"""Cube (cube.dev) REST client and the ``data_binding`` node property it serves."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import os
import re
import time
from typing import Any, Optional
from urllib.parse import urlparse

import httpx

BINDING_PROPERTY = "data_binding"
DEFAULT_ROW_LIMIT = 100
MAX_ROW_LIMIT = 500
MAX_VIEWS = 20
REQUEST_TIMEOUT = 30.0
TOKEN_TTL_SECONDS = 300
_CONTINUE_WAIT = "Continue wait"
_POLL_INTERVAL = 0.5
_VIEW_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_QUERY_KEYS = frozenset({
    "measures",
    "dimensions",
    "timeDimensions",
    "filters",
    "segments",
    "order",
    "limit",
    "offset",
    "ungrouped",
    "timezone",
})


class CubeError(Exception):
    """Raised with an HTTP status and a stable ``code`` the Explorer maps to UI text."""

    def __init__(self, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def sign_token(secret: str, now: Optional[int] = None) -> str:
    """HS256 JWT accepted by Cube when signed with ``CUBEJS_API_SECRET``."""
    issued = int(time.time()) if now is None else now
    header = _b64url(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode())
    payload = _b64url(json.dumps({"iat": issued, "exp": issued + TOKEN_TTL_SECONDS}, separators=(",", ":")).encode())
    signing_input = f"{header}.{payload}".encode("ascii")
    signature = hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
    return f"{header}.{payload}.{_b64url(signature)}"


def validate_binding(binding: Any) -> dict[str, Any]:
    """Return a normalized binding or raise ``ValueError``.

    Views carry Cube JSON queries, never SQL: Cube compiles them against its
    own data model, so a node can only reach members that model exposes.
    """
    if not isinstance(binding, dict):
        raise ValueError("Binding must be an object with a 'views' list.")
    views = binding.get("views")
    if not isinstance(views, list) or not views:
        raise ValueError("Binding needs at least one view.")
    if len(views) > MAX_VIEWS:
        raise ValueError(f"Binding has more than {MAX_VIEWS} views.")

    normalized: list[dict[str, Any]] = []
    seen: set[str] = set()
    for index, view in enumerate(views):
        if not isinstance(view, dict):
            raise ValueError(f"View {index + 1} must be an object.")
        view_id = str(view.get("id") or "").strip()
        if not _VIEW_ID.fullmatch(view_id):
            raise ValueError(f"View {index + 1} needs an id of letters, digits, '_' or '-'.")
        if view_id in seen:
            raise ValueError(f"View id '{view_id}' is used twice.")
        seen.add(view_id)
        query = view.get("query")
        if not isinstance(query, dict):
            raise ValueError(f"View '{view_id}' needs a Cube query object.")
        unknown = sorted(set(query) - _QUERY_KEYS)
        if unknown:
            raise ValueError(f"View '{view_id}' has unsupported query keys: {', '.join(unknown)}.")
        if not query.get("measures") and not query.get("dimensions"):
            raise ValueError(f"View '{view_id}' must select measures or dimensions.")
        label = str(view.get("label") or "").strip() or view_id
        normalized.append({"id": view_id, "label": label, "query": query})
    return {"source": "cube", "views": normalized}


def bounded_query(query: dict[str, Any]) -> dict[str, Any]:
    bounded = dict(query)
    try:
        limit = int(bounded.get("limit") or DEFAULT_ROW_LIMIT)
    except (TypeError, ValueError):
        limit = DEFAULT_ROW_LIMIT
    bounded["limit"] = max(1, min(limit, MAX_ROW_LIMIT))
    return bounded


def result_columns(query: dict[str, Any], annotation: dict[str, Any]) -> list[dict[str, Any]]:
    """Columns in query order: dimensions, time dimensions, then measures.

    Cube's annotation maps are unordered, so they only supply titles and types.
    """
    described: dict[str, dict[str, Any]] = {}
    for group in ("dimensions", "timeDimensions", "measures"):
        for key, meta in (annotation.get(group) or {}).items():
            described[key] = meta if isinstance(meta, dict) else {}

    time_keys = [
        f"{item['dimension']}.{item['granularity']}"
        for item in query.get("timeDimensions") or []
        if isinstance(item, dict) and item.get("dimension") and item.get("granularity")
    ]
    ordered = [*(query.get("dimensions") or []), *time_keys, *(query.get("measures") or [])]
    ordered += [key for key in described if key not in ordered]

    columns: list[dict[str, Any]] = []
    for key in dict.fromkeys(ordered):
        meta = described.get(key, {})
        columns.append({
            "key": key,
            "title": meta.get("shortTitle") or meta.get("title") or key,
            "type": meta.get("type") or "string",
        })
    return columns


class CubeClient:
    def __init__(
        self,
        base_url: str,
        api_secret: str,
        *,
        timeout: float = REQUEST_TIMEOUT,
        transport: Optional[httpx.AsyncBaseTransport] = None,
    ) -> None:
        self.base_url = base_url.strip().rstrip("/")
        self.api_secret = api_secret
        self.timeout = timeout
        self._transport = transport

    @classmethod
    def from_env(cls) -> "CubeClient":
        return cls(
            os.environ.get("SEMANTICA_CUBE_URL", ""),
            os.environ.get("SEMANTICA_CUBE_API_SECRET", ""),
        )

    @property
    def configured(self) -> bool:
        parsed = urlparse(self.base_url)
        return parsed.scheme in ("http", "https") and bool(parsed.netloc) and bool(self.api_secret)

    def _client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            base_url=f"{self.base_url}/cubejs-api/v1",
            timeout=self.timeout,
            transport=self._transport,
            trust_env=False,
            headers={"Authorization": sign_token(self.api_secret)},
        )

    def _require_configured(self) -> None:
        if not self.configured:
            raise CubeError(503, "cube_not_configured", "Cube is not configured. Set SEMANTICA_CUBE_URL and SEMANTICA_CUBE_API_SECRET.")

    async def meta(self) -> dict[str, Any]:
        self._require_configured()
        async with self._client() as client:
            response = await self._send(client, "GET", "/meta")
        return response

    async def load(self, query: dict[str, Any]) -> dict[str, Any]:
        self._require_configured()
        deadline = time.monotonic() + self.timeout
        async with self._client() as client:
            while True:
                body = await self._send(client, "POST", "/load", json={"query": query})
                if body.get("error") != _CONTINUE_WAIT:
                    return body
                if time.monotonic() >= deadline:
                    raise CubeError(504, "cube_timeout", "Cube did not finish the query in time.")
                await asyncio.sleep(_POLL_INTERVAL)

    async def _send(self, client: httpx.AsyncClient, method: str, path: str, **kwargs: Any) -> dict[str, Any]:
        try:
            response = await client.request(method, path, **kwargs)
        except httpx.HTTPError as exc:
            raise CubeError(502, "cube_unreachable", f"Cube is unreachable: {exc}") from exc
        try:
            body = response.json()
        except ValueError:
            body = {}
        if response.status_code >= 400:
            message = str((body.get("error") if isinstance(body, dict) else None) or response.text or response.status_code)
            if response.status_code in (401, 403):
                raise CubeError(502, "cube_unauthorized", message)
            status_code = 422 if response.status_code == 400 else 502
            raise CubeError(status_code, "cube_query_failed", message)
        if not isinstance(body, dict):
            raise CubeError(502, "cube_query_failed", "Cube returned an unexpected response.")
        if body.get("error") and body.get("error") != _CONTINUE_WAIT:
            raise CubeError(422, "cube_query_failed", str(body["error"]))
        return body
