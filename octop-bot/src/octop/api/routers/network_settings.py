"""Authenticated controls for the server's outbound connection policy."""

import asyncio

from fastapi import APIRouter, Depends

from octop.api.deps import get_server, require_admin
from octop.infra import network
from octop.infra.server import OctopServer

router = APIRouter(prefix="/settings/network", dependencies=[Depends(require_admin())])


@router.get("", summary="Show outbound network settings", response_model=network.NetworkView)
async def get_network_settings(server: OctopServer = Depends(get_server)) -> network.NetworkView:
    assert server.services is not None
    return await asyncio.to_thread(network.view, server.services)


@router.put("", summary="Apply outbound network settings", response_model=network.NetworkView)
async def save_network_settings(
    body: network.NetworkDraft, server: OctopServer = Depends(get_server)
) -> network.NetworkView:
    assert server.services is not None
    await asyncio.to_thread(network.configure, server.services, body)
    return await asyncio.to_thread(network.view, server.services)


@router.post(
    "/test",
    summary="Test the draft route to GitHub without saving",
    response_model=network.NetworkTest,
)
async def test_network_settings(
    body: network.NetworkDraft, server: OctopServer = Depends(get_server)
) -> network.NetworkTest:
    assert server.services is not None
    return await network.probe(server.services, body)
