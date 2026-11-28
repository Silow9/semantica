"""Per-node data views served through Cube, configured by the ``data_binding`` property."""

from __future__ import annotations

from typing import Any, NoReturn, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel

from ..cube_client import (
    BINDING_PROPERTY,
    CubeClient,
    CubeError,
    bounded_query,
    result_columns,
    validate_binding,
)
from ..dependencies import get_session
from ..session import GraphSession

router = APIRouter(prefix="/api/node-data", tags=["node-data"])


class BindingUpdate(BaseModel):
    node_id: str
    binding: Optional[dict[str, Any]] = None


class ViewQuery(BaseModel):
    node_id: str
    view_id: str


def get_cube_client(request: Request) -> CubeClient:
    return getattr(request.app.state, "cube_client", None) or CubeClient.from_env()


def _raise(status_code: int, code: str, message: str) -> NoReturn:
    raise HTTPException(status_code=status_code, detail={"code": code, "message": message})


def _raise_cube(error: CubeError) -> NoReturn:
    _raise(error.status_code, error.code, error.message)


def _node_binding(session: GraphSession, node_id: str) -> Optional[dict[str, Any]]:
    node = session.get_node(node_id)
    if node is None:
        _raise(status.HTTP_404_NOT_FOUND, "node_not_found", f"Node '{node_id}' was not found.")
    raw = (node.get("properties") or {}).get(BINDING_PROPERTY)
    if raw is None:
        return None
    try:
        return validate_binding(raw)
    except ValueError as exc:
        _raise(status.HTTP_422_UNPROCESSABLE_ENTITY, "invalid_binding", str(exc))


@router.get("/status")
def cube_status(cube: CubeClient = Depends(get_cube_client)) -> dict[str, Any]:
    return {"configured": cube.configured}


@router.get("/cubes")
async def list_cubes(cube: CubeClient = Depends(get_cube_client)) -> dict[str, Any]:
    try:
        meta = await cube.meta()
    except CubeError as error:
        _raise_cube(error)

    def members(items: Any) -> list[dict[str, Any]]:
        return [
            {"name": item.get("name"), "title": item.get("shortTitle") or item.get("title"), "type": item.get("type")}
            for item in items or []
            if isinstance(item, dict) and item.get("name")
        ]

    cubes = [
        {
            "name": item.get("name"),
            "title": item.get("title"),
            "measures": members(item.get("measures")),
            "dimensions": members(item.get("dimensions")),
        }
        for item in meta.get("cubes") or []
        if isinstance(item, dict) and item.get("name")
    ]
    return {"cubes": cubes}


@router.get("/binding")
def read_binding(
    node_id: str = Query(...),
    session: GraphSession = Depends(get_session),
) -> dict[str, Any]:
    return {"node_id": node_id, "binding": _node_binding(session, node_id)}


@router.put("/binding")
def write_binding(
    body: BindingUpdate,
    session: GraphSession = Depends(get_session),
) -> dict[str, Any]:
    binding = None
    if body.binding is not None:
        try:
            binding = validate_binding(body.binding)
        except ValueError as exc:
            _raise(status.HTTP_422_UNPROCESSABLE_ENTITY, "invalid_binding", str(exc))
    try:
        changed = session.set_node_property(body.node_id, BINDING_PROPERTY, binding)
    except KeyError:
        _raise(status.HTTP_404_NOT_FOUND, "node_not_found", f"Node '{body.node_id}' was not found.")
    return {"node_id": body.node_id, "binding": binding, "changed": changed}


@router.post("/query")
async def query_view(
    body: ViewQuery,
    session: GraphSession = Depends(get_session),
    cube: CubeClient = Depends(get_cube_client),
) -> dict[str, Any]:
    binding = _node_binding(session, body.node_id)
    view = next((item for item in (binding or {}).get("views", []) if item["id"] == body.view_id), None)
    if view is None:
        _raise(status.HTTP_404_NOT_FOUND, "view_not_found", f"Node '{body.node_id}' has no data view '{body.view_id}'.")

    query = bounded_query(view["query"])
    try:
        result = await cube.load(query)
    except CubeError as error:
        _raise_cube(error)

    rows = result.get("data") or []
    return {
        "node_id": body.node_id,
        "view": {"id": view["id"], "label": view["label"]},
        "columns": result_columns(query, result.get("annotation") or {}),
        "rows": rows,
        "row_count": len(rows),
        "limit": query["limit"],
    }
