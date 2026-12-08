"""Pull content from non-file sources into the parsed-item shape used by document libraries."""

from __future__ import annotations

import importlib.util
import json
import re
import tempfile
from html import escape
from pathlib import Path
from typing import Any, Callable
from urllib.parse import quote, quote_plus

MAX_PAGES = 50
MAX_ROWS = 1000
MAX_EMAILS = 200
MAX_REPO_FILES = 300
MAX_TEXT_CHARS = 200_000
TABLE_ROWS_PER_ITEM = 100
_READ_ONLY_SQL = re.compile(r"^\s*(select|with|show|describe|desc|explain)\b", re.IGNORECASE)


class SourceIngestError(Exception):
    def __init__(self, status_code: int, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def _text_item(text: str) -> dict[str, Any]:
    return {"text": text[:MAX_TEXT_CHARS], "doc_type_kwd": "text"}


def _cell(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False, default=str)
    return str(value)


def rows_to_items(rows: list[dict[str, Any]], caption: str = "") -> list[dict[str, Any]]:
    columns: list[str] = []
    for row in rows:
        for key in row:
            if key not in columns:
                columns.append(str(key))
    items = []
    for start in range(0, len(rows), TABLE_ROWS_PER_ITEM):
        chunk = rows[start:start + TABLE_ROWS_PER_ITEM]
        head = "".join(f"<th>{escape(column)}</th>" for column in columns)
        body = "".join(
            "<tr>" + "".join(f"<td>{escape(_cell(row.get(column)))}</td>" for column in columns) + "</tr>"
            for row in chunk
        )
        caption_html = f"<caption>{escape(caption)}</caption>" if caption else ""
        items.append({
            "text": f"<table>{caption_html}<thead><tr>{head}</tr></thead><tbody>{body}</tbody></table>",
            "doc_type_kwd": "table",
        })
    return items


def _required(params: dict[str, Any], key: str) -> str:
    value = str(params.get(key) or "").strip()
    if not value:
        raise SourceIngestError(422, f"'{key}' is required.")
    return value


def _bounded(params: dict[str, Any], key: str, default: int, ceiling: int) -> int:
    try:
        value = int(params.get(key) or default)
    except (TypeError, ValueError) as exc:
        raise SourceIngestError(422, f"'{key}' must be a number.") from exc
    return max(1, min(value, ceiling))


def _headers(params: dict[str, Any]) -> dict[str, str] | None:
    raw = params.get("headers")
    if not raw:
        return None
    if isinstance(raw, dict):
        return {str(k): str(v) for k, v in raw.items()}
    try:
        parsed = json.loads(str(raw))
    except json.JSONDecodeError as exc:
        raise SourceIngestError(422, "'headers' must be a JSON object.") from exc
    if not isinstance(parsed, dict):
        raise SourceIngestError(422, "'headers' must be a JSON object.")
    return {str(k): str(v) for k, v in parsed.items()}


def _web(params: dict[str, Any]) -> dict[str, Any]:
    from ..ingest.web_ingestor import WebIngestor

    url = _required(params, "url")
    mode = str(params.get("mode") or "url")
    limit = _bounded(params, "max_pages", 10, MAX_PAGES)
    ingestor = WebIngestor(respect_robots=True)
    runners: dict[str, Callable[[], Any]] = {
        "url": lambda: [ingestor.ingest_url(url)],
        "sitemap": lambda: ingestor.crawl_sitemap(url, max_urls=limit),
        "crawl": lambda: ingestor.crawl_domain(url, max_pages=limit),
    }
    if mode not in runners:
        raise SourceIngestError(422, f"Unknown web mode '{mode}'.")
    pages = runners[mode]()
    items = [_text_item(f"{page.title}\n{page.url}\n\n{page.text}".strip()) for page in pages if page.text]
    return {"name": url, "parser": "WebIngestor", "format": "web", "items": items}


def _feed(params: dict[str, Any]) -> dict[str, Any]:
    from ..ingest.feed_ingestor import FeedIngestor

    url = _required(params, "url")
    feed = FeedIngestor().ingest_feed(url)
    items = [
        _text_item("\n".join(part for part in (
            entry.title,
            entry.link,
            entry.published.isoformat() if entry.published else "",
            entry.content or entry.description,
        ) if part))
        for entry in feed.items
    ]
    return {"name": feed.title or url, "parser": "FeedIngestor", "format": "feed", "items": items}


def _api(params: dict[str, Any]) -> dict[str, Any]:
    from ..ingest.api_ingestor import RESTIngestor

    url = _required(params, "url")
    result = RESTIngestor().ingest_endpoint(url, headers=_headers(params))
    data = result.data
    if isinstance(data, dict):
        nested = next((value for value in data.values() if isinstance(value, list) and value and isinstance(value[0], dict)), None)
        data = nested if nested is not None else data
    if isinstance(data, list) and data and all(isinstance(row, dict) for row in data):
        items = rows_to_items(data[:MAX_ROWS], url)
    else:
        items = [_text_item(json.dumps(data, ensure_ascii=False, indent=2, default=str) if not isinstance(data, str) else data)]
    return {"name": url, "parser": "RESTIngestor", "format": "api", "items": items}


_SQL_DIALECTS = {
    "postgresql": ("postgresql", "5432"),
    "mysql": ("mysql+pymysql", "3306"),
    "mariadb": ("mysql+pymysql", "3306"),
    "mssql": ("mssql+pyodbc", "1433"),
    "oracle": ("oracle+oracledb", "1521"),
}


def sql_connection(params: dict[str, Any]) -> str:
    explicit = str(params.get("connection") or "").strip()
    if explicit:
        return explicit
    db_type = str(params.get("db_type") or "").strip().lower()
    spec = _SQL_DIALECTS.get(db_type)
    if spec is None:
        raise SourceIngestError(422, f"Unsupported database type '{db_type}'.")
    scheme, default_port = spec
    host = _required(params, "host")
    if any(char in host for char in " /@?#"):
        raise SourceIngestError(422, "'host' is invalid.")
    port = str(params.get("port") or default_port).strip()
    if not port.isdigit():
        raise SourceIngestError(422, "'port' must be a number.")
    username = quote(_required(params, "username"), safe="")
    password = quote(str(params.get("password") or ""), safe="")
    database = quote(_required(params, "database"), safe="")
    url = f"{scheme}://{username}:{password}@{host}:{port}/{database}"
    if db_type == "mssql":
        url += "?driver=" + quote_plus("ODBC Driver 18 for SQL Server")
    return url


def _sql(params: dict[str, Any]) -> dict[str, Any]:
    from ..ingest.db_ingestor import DBIngestor

    connection = sql_connection(params)
    table = str(params.get("table") or "").strip()
    query = str(params.get("query") or "").strip()
    limit = _bounded(params, "limit", 200, MAX_ROWS)
    ingestor = DBIngestor()
    if query:
        if not _READ_ONLY_SQL.match(query):
            raise SourceIngestError(422, "Only read-only queries (SELECT / WITH / SHOW / DESCRIBE / EXPLAIN) are allowed.")
        rows = ingestor.execute_query(connection, query)[:limit]
        name = query.splitlines()[0][:80]
    elif table:
        rows = ingestor.export_table(connection, table, limit=limit).rows
        name = table
    else:
        raise SourceIngestError(422, "Provide either a table name or a query.")
    return {"name": name, "parser": "DBIngestor", "format": "sql", "items": rows_to_items(rows, name)}


def _email(params: dict[str, Any]) -> dict[str, Any]:
    from ..ingest.methods import ingest_email

    host = _required(params, "host")
    mailbox = str(params.get("mailbox") or "INBOX")
    source = {
        "host": host,
        "username": _required(params, "username"),
        "password": str(params.get("password") or ""),
        "mailbox": mailbox,
        "max_emails": _bounded(params, "max_emails", 50, MAX_EMAILS),
    }
    messages = ingest_email(source, method="imap")
    if not isinstance(messages, list):
        messages = [messages]
    items = [
        _text_item("\n".join(part for part in (
            message.subject,
            f"From: {message.from_address}",
            f"To: {', '.join(message.to_addresses)}",
            message.date.isoformat() if message.date else "",
            "",
            message.body_text,
        ) if part is not None))
        for message in messages
    ]
    return {"name": f"{host}/{mailbox}", "parser": "EmailIngestor", "format": "email", "items": items}


def _repo(params: dict[str, Any]) -> dict[str, Any]:
    from ..ingest.methods import ingest_repository

    url = _required(params, "url")
    options: dict[str, Any] = {"depth": 1, "include_history": False}
    branch = str(params.get("branch") or "").strip()
    if branch:
        options["branch"] = branch
    extensions = [part.strip() for part in str(params.get("extensions") or "").split(",") if part.strip()]
    if extensions:
        options["include_extensions"] = extensions
    result = ingest_repository(url, method="clone", **options)
    files = result.get("code_files", [])[:MAX_REPO_FILES]
    items = [_text_item(f"{entry.get('path')}\n\n{entry.get('content') or ''}") for entry in files if entry.get("content")]
    return {"name": url, "parser": "RepoIngestor", "format": "repo", "items": items}


def _mcp(params: dict[str, Any]) -> dict[str, Any]:
    from ..ingest.methods import ingest_mcp

    url = _required(params, "url")
    result = ingest_mcp({"url": url, "headers": _headers(params)}, method="all")
    records = result if isinstance(result, list) else [result]
    items = []
    for record in records:
        content = record.content
        text = content if isinstance(content, str) else json.dumps(content, ensure_ascii=False, indent=2, default=str)
        label = record.resource_uri or record.tool_name or ""
        items.append(_text_item(f"{label}\n\n{text}".strip()))
    return {"name": url, "parser": "MCPIngestor", "format": "mcp", "items": items}


SOURCES: dict[str, tuple[Callable[[dict[str, Any]], dict[str, Any]], tuple[str, ...]]] = {
    "web": (_web, ("bs4",)),
    "feed": (_feed, ("requests",)),
    "api": (_api, ("requests",)),
    "sql": (_sql, ("sqlalchemy",)),
    "email": (_email, ("bs4",)),
    "repo": (_repo, ("git",)),
    "mcp": (_mcp, ("requests",)),
}

_DEPENDENCY_PACKAGES = {"bs4": "beautifulsoup4", "git": "GitPython", "sqlalchemy": "SQLAlchemy", "requests": "requests", "pyarrow": "pyarrow"}


def _missing(modules: tuple[str, ...]) -> list[str]:
    return [_DEPENDENCY_PACKAGES.get(module, module) for module in modules if importlib.util.find_spec(module) is None]


def source_kinds() -> list[dict[str, Any]]:
    kinds = [{"id": kind, "missing": _missing(modules)} for kind, (_, modules) in SOURCES.items()]
    kinds.append({"id": "parquet", "missing": _missing(("pyarrow",))})
    return kinds


def ingest_source(kind: str, params: dict[str, Any]) -> dict[str, Any]:
    entry = SOURCES.get(kind)
    if entry is None:
        raise SourceIngestError(422, f"Unknown source '{kind}'.")
    handler, modules = entry
    missing = _missing(modules)
    if missing:
        raise SourceIngestError(422, f"Missing dependency: pip install {' '.join(missing)}")
    try:
        result = handler(params or {})
    except SourceIngestError:
        raise
    except ImportError as exc:
        raise SourceIngestError(422, f"Missing dependency: {exc}") from exc
    except Exception as exc:
        raise SourceIngestError(502, str(exc) or exc.__class__.__name__) from exc
    if not result["items"]:
        raise SourceIngestError(422, "The source returned no content.")
    return result


def parse_parquet(name: str, data: bytes) -> dict[str, Any]:
    payload = {"name": name, "size": len(data), "parser": "ParquetIngestor", "format": "parquet", "encoding": "", "items": [], "warnings": [], "error": None}
    if importlib.util.find_spec("pyarrow") is None:
        payload["error"] = "Missing dependency: pip install pyarrow"
        return payload
    from ..ingest.parquet_ingestor import ParquetIngestor

    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "upload.parquet"
        path.write_bytes(data)
        try:
            result = ParquetIngestor().ingest_file(path, limit=MAX_ROWS)
        except Exception as exc:
            payload["error"] = str(exc) or exc.__class__.__name__
            return payload
    if result.row_count > len(result.data):
        payload["warnings"].append(f"truncated to the first {len(result.data)} rows")
    payload["items"] = rows_to_items(result.data, name)
    return payload
