"""Pull non-file sources into a document library and parse Parquet uploads."""

import io

import pytest


def _client(tmp_path, monkeypatch):
    pytest.importorskip("fastapi")
    from semantica.context.context_graph import ContextGraph
    from semantica.explorer.app import create_app
    from semantica.explorer.session import GraphSession
    from starlette.testclient import TestClient

    monkeypatch.setenv("SEMANTICA_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("SEMANTICA_ALLOW_ANONYMOUS", "true")
    return TestClient(create_app(session=GraphSession(ContextGraph(advanced_analytics=False))))


def test_ingest_source_writes_parsed_items(tmp_path, monkeypatch):
    from semantica.explorer import source_ingest

    def fake(params):
        return {
            "name": params["url"],
            "parser": "FakeIngestor",
            "format": "web",
            "items": source_ingest.rows_to_items([{"machine": "IM-01", "state": "<run>"}], "t"),
        }

    def broken(params):
        raise RuntimeError("connection refused")

    monkeypatch.setitem(source_ingest.SOURCES, "fake", (fake, ()))
    monkeypatch.setitem(source_ingest.SOURCES, "broken", (broken, ()))
    monkeypatch.setitem(source_ingest.SOURCES, "needs", (fake, ("module_that_does_not_exist",)))

    with _client(tmp_path, monkeypatch) as client:
        library_id = client.get("/api/document-libraries").json()["libraries"][0]["id"]
        kinds = {entry["id"]: entry["missing"] for entry in client.get("/api/documents/source-kinds").json()["kinds"]}
        assert kinds["fake"] == []
        assert kinds["needs"] == ["module_that_does_not_exist"]

        created = client.post(
            "/api/documents/ingest-source",
            json={"kind": "fake", "library_id": library_id, "params": {"url": "https://example.com"}},
        )
        assert created.status_code == 200
        document = created.json()["document"]
        assert document["source"] == "fake"
        assert document["status"] == "done"
        detail = client.get(f"/api/documents/{document['id']}").json()
        assert detail["items"][0]["doc_type_kwd"] == "table"
        assert "&lt;run&gt;" in detail["items"][0]["text"]
        assert client.get(f"/api/documents?library_id={library_id}").json()["documents"][0]["id"] == document["id"]

        assert client.post("/api/documents/ingest-source", json={"kind": "nope", "library_id": library_id}).status_code == 422
        assert client.post("/api/documents/ingest-source", json={"kind": "needs", "library_id": library_id}).status_code == 422
        failed = client.post("/api/documents/ingest-source", json={"kind": "broken", "library_id": library_id})
        assert failed.status_code == 502
        assert "connection refused" in failed.json()["detail"]
        missing = client.post("/api/documents/ingest-source", json={"kind": "fake", "library_id": "ab" * 16, "params": {"url": "x"}})
        assert missing.status_code == 404


def test_sql_connection_fills_default_port():
    from semantica.explorer.source_ingest import SourceIngestError, sql_connection

    mysql = sql_connection({
        "db_type": "mysql",
        "host": "db.internal",
        "username": "reader",
        "password": "p@ss",
        "database": "plant",
    })
    assert mysql == "mysql+pymysql://reader:p%40ss@db.internal:3306/plant"
    postgres = sql_connection({
        "db_type": "postgresql",
        "host": "localhost",
        "port": "5433",
        "username": "app",
        "password": "secret",
        "database": "docs",
    })
    assert postgres == "postgresql://app:secret@localhost:5433/docs"
    assert sql_connection({"connection": "sqlite:///local.db", "db_type": "mysql"}) == "sqlite:///local.db"
    server = sql_connection({
        "db_type": "mssql",
        "host": "sql.internal",
        "username": "reader",
        "password": "secret",
        "database": "plant",
    })
    assert server.startswith("mssql+pyodbc://reader:secret@sql.internal:1433/plant?driver=")
    with pytest.raises(SourceIngestError):
        sql_connection({"db_type": "sqlite", "host": "localhost", "database": "x"})


def test_sql_rejects_write_queries():
    from semantica.explorer.source_ingest import SourceIngestError, _READ_ONLY_SQL

    assert _READ_ONLY_SQL.match("  select * from t")
    assert _READ_ONLY_SQL.match("WITH x AS (SELECT 1) SELECT * FROM x")
    assert not _READ_ONLY_SQL.match("DELETE FROM t")
    assert issubclass(SourceIngestError, Exception)


def test_parquet_upload_is_parsed_as_table(tmp_path, monkeypatch):
    pa = pytest.importorskip("pyarrow")
    pq = pytest.importorskip("pyarrow.parquet")
    buffer = io.BytesIO()
    pq.write_table(pa.table({"machine": ["IM-01", "IM-02"], "cycles": [10, 12]}), buffer)

    with _client(tmp_path, monkeypatch) as client:
        uploaded = client.post(
            "/api/documents/upload",
            files=[("files", ("cycles.parquet", buffer.getvalue(), "application/octet-stream"))],
        )
        assert uploaded.status_code == 200
        document = uploaded.json()["documents"][0]
        assert document["status"] == "done", document["error"]
        assert document["parser"] == "ParquetIngestor"
        detail = client.get(f"/api/documents/{document['id']}").json()
        assert "IM-02" in detail["items"][0]["text"]
