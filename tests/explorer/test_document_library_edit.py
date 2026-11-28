"""Rename and delete document libraries, and keep their modification time."""

import pytest


def test_library_rename_delete_and_updated_at(tmp_path, monkeypatch):
    pytest.importorskip("fastapi")
    from semantica.context.context_graph import ContextGraph
    from semantica.explorer.app import create_app
    from semantica.explorer.session import GraphSession
    from starlette.testclient import TestClient

    monkeypatch.setenv("SEMANTICA_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("SEMANTICA_ALLOW_ANONYMOUS", "true")
    app = create_app(session=GraphSession(ContextGraph(advanced_analytics=False)))
    with TestClient(app) as client:
        listed = client.get("/api/document-libraries")
        assert listed.status_code == 200
        default = listed.json()["libraries"][0]
        assert default["updated_at"]

        renamed = client.put(
            f"/api/document-libraries/{default['id']}",
            json={"name": "合同库", "description": "存放合同原文"},
        )
        assert renamed.status_code == 200
        assert renamed.json()["name"] == "合同库"
        assert renamed.json()["description"] == "存放合同原文"
        assert renamed.json()["updated_at"] >= default["updated_at"]
        listed_again = client.get("/api/document-libraries").json()
        saved = next(item for item in listed_again["libraries"] if item["id"] == default["id"])
        assert saved["description"] == "存放合同原文"

        kept = client.put(f"/api/document-libraries/{default['id']}", json={"name": "合同库"})
        assert kept.status_code == 200
        assert kept.json()["description"] == "存放合同原文"

        cleared = client.put(f"/api/document-libraries/{default['id']}", json={"name": "合同库", "description": "  "})
        assert cleared.status_code == 200
        assert cleared.json()["description"] == ""

        too_long = client.put(
            f"/api/document-libraries/{default['id']}",
            json={"name": "合同库", "description": "x" * 401},
        )
        assert too_long.status_code == 422

        blank = client.put(f"/api/document-libraries/{default['id']}", json={"name": "   "})
        assert blank.status_code == 422

        other = client.post("/api/document-libraries", json={"name": "采购库"})
        assert other.status_code == 200
        other_id = other.json()["id"]
        duplicate = client.put(f"/api/document-libraries/{default['id']}", json={"name": "采购库"})
        assert duplicate.status_code == 409

        before = other.json()["updated_at"]
        uploaded = client.post(
            "/api/documents/upload",
            data={"library_id": other_id},
            files=[("files", ("note.txt", "采购说明".encode(), "text/plain"))],
        )
        assert uploaded.status_code == 200
        document_id = uploaded.json()["documents"][0]["id"]
        refreshed = client.get("/api/document-libraries").json()
        touched = next(item for item in refreshed["libraries"] if item["id"] == other_id)
        assert touched["document_count"] == 1
        assert touched["updated_at"] >= before

        missing = client.delete("/api/document-libraries/" + "ab" * 16)
        assert missing.status_code == 404

        removed = client.delete(f"/api/document-libraries/{other_id}")
        assert removed.status_code == 200
        after = client.get("/api/document-libraries").json()
        assert all(item["id"] != other_id for item in after["libraries"])
        assert any(item["id"] == default["id"] and item["name"] == "合同库" for item in after["libraries"])
        assert client.get(f"/api/documents/{document_id}").status_code == 404
        assert not (tmp_path / "documents" / document_id).exists()
