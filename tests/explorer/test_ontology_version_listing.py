"""Loaded ontologies show up on the versions tab without a prior publish."""

import pytest

pytest.importorskip("fastapi")

from fastapi.testclient import TestClient  # noqa: E402

from semantica.context.context_graph import ContextGraph  # noqa: E402
from semantica.explorer.app import create_app  # noqa: E402
from semantica.explorer.session import GraphSession  # noqa: E402

ONTOLOGY_URI = "http://example.org/demo"
ONTOLOGY = f"""
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
<{ONTOLOGY_URI}> a owl:Ontology ;
    rdfs:label "Demo" ;
    owl:versionInfo "2.4" .
<{ONTOLOGY_URI}#Thing> a owl:Class ; rdfs:label "Thing" .
"""


def _client() -> TestClient:
    return TestClient(create_app(session=GraphSession(ContextGraph(advanced_analytics=False))))


def test_loaded_ontology_is_listed_as_its_current_version():
    with _client() as client:
        loaded = client.post(
            "/api/ontology/load",
            json={"content": ONTOLOGY, "format": "turtle"},
        )
        assert loaded.status_code == 200, loaded.text
        registry = client.get("/api/ontology/registry").json()
        entry = next(item for item in registry if item["uri"] == ONTOLOGY_URI)

        listed = client.get("/api/ontology/versions", params={"uri": ONTOLOGY_URI})
        assert listed.status_code == 200, listed.text
        versions = listed.json()

    assert entry["version"]
    assert [item["version_id"] for item in versions] == [entry["version"]]
    assert versions[0]["ontology_uri"] == ONTOLOGY_URI
    assert versions[0]["state"] == "published"
    assert versions[0]["date"]


def test_version_date_uses_graph_update_when_the_ontology_has_none(monkeypatch, tmp_path):
    monkeypatch.setenv("SEMANTICA_DATA_DIR", str(tmp_path))
    with _client() as client:
        loaded = client.post("/api/ontology/load", json={"content": ONTOLOGY, "format": "turtle"})
        assert loaded.status_code == 200, loaded.text
        client.app.state.ontology_registry.clear()
        active_id = client.get("/api/graphs").json()["active_id"]
        listed = client.get(
            "/api/ontology/versions",
            params={"uri": ONTOLOGY_URI, "graph_id": active_id},
        )

    assert listed.status_code == 200, listed.text
    versions = listed.json()
    assert versions
    assert versions[0]["date"]


def test_ontology_dropdown_follows_the_selected_graph(monkeypatch, tmp_path):
    monkeypatch.setenv("SEMANTICA_DATA_DIR", str(tmp_path))
    with _client() as client:
        loaded = client.post("/api/ontology/load", json={"content": ONTOLOGY, "format": "turtle"})
        assert loaded.status_code == 200, loaded.text
        listing = client.get("/api/graphs")
        assert listing.status_code == 200, listing.text
        active_id = listing.json()["active_id"]
        created = client.post("/api/graphs", json={"name": "空白图谱", "activate": False})
        assert created.status_code == 200, created.text
        empty_id = created.json()["id"]

        in_active = client.get("/api/ontology/registry", params={"graph_id": active_id})
        in_empty = client.get("/api/ontology/registry", params={"graph_id": empty_id})
        versions = client.get("/api/ontology/versions", params={"uri": ONTOLOGY_URI, "graph_id": active_id})

    assert in_active.status_code == 200, in_active.text
    assert any(entry["uri"] == ONTOLOGY_URI for entry in in_active.json())
    assert in_empty.status_code == 200, in_empty.text
    assert all(entry["uri"] != ONTOLOGY_URI for entry in in_empty.json())
    assert versions.status_code == 200, versions.text
    assert versions.json()


def test_unknown_ontology_lists_no_versions():
    with _client() as client:
        listed = client.get("/api/ontology/versions", params={"uri": "http://example.org/missing"})
    assert listed.status_code == 200
    assert listed.json() == []


def test_staged_draft_is_listed_as_a_proposal():
    with _client() as client:
        client.post("/api/ontology/load", json={"content": ONTOLOGY, "format": "turtle"})
        saved = client.patch(
            "/api/ontology/draft",
            json={
                "ontology_uri": ONTOLOGY_URI,
                "author": "user",
                "summary": "add class",
                "diff": {"added_classes": [f"{ONTOLOGY_URI}#New"]},
            },
        )
        assert saved.status_code == 200, saved.text
        listed = client.get("/api/ontology/proposals", params={"ontology_uri": ONTOLOGY_URI})

    assert listed.status_code == 200, listed.text
    proposals = listed.json()
    assert len(proposals) == 1
    assert proposals[0]["state"] == "draft"
    assert proposals[0]["summary"] == "add class"
    assert proposals[0]["ontology_uri"] == ONTOLOGY_URI
