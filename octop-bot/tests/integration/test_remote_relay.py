"""Real TLS connections with short-lived test-only leaf certificates on loopback."""

from __future__ import annotations

import asyncio
import ipaddress
import ssl
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed, InvalidHandshake

from octop.infra.remote_access import relay
from tests.integration.test_remote_access import (
    REQUEST,
    URL,
    A,
    Runs,
    approve,
    claim,
    invite,
    proof,
)

ORIGIN = "https://phone.example"


def identity(tmp_path: Path, name: str):
    key = ec.generate_private_key(ec.SECP256R1())
    subject = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, name)])
    now = datetime.now(UTC)
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=5))
        .not_valid_after(now + timedelta(hours=1))
        .add_extension(
            x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]),
            critical=False,
        )
        .sign(key, hashes.SHA256())
    )
    pem, key_path = tmp_path / f"{name}.crt", tmp_path / f"{name}.key"
    pem.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    key_path.write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    return pem, key_path


def contexts(tmp_path):
    route = identity(tmp_path, "relay")
    desktop = identity(tmp_path, "desktop")
    phone_origin = identity(tmp_path, "phone-site")
    relay_server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    relay_server.load_cert_chain(*route)
    relay_server.verify_mode = ssl.CERT_REQUIRED
    relay_server.load_verify_locations(cafile=desktop[0])
    outbound = ssl.create_default_context(cafile=route[0])
    outbound.load_cert_chain(*desktop)
    gateway = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    gateway.load_cert_chain(*phone_origin)
    phone = ssl.create_default_context(cafile=phone_origin[0])
    return relay_server, outbound, gateway, phone


async def test_blind_relay_forwards_only_scoped_wss_and_cannot_present_its_own_cert(
    env, tmp_path, monkeypatch
):
    import json

    from octop.infra.remote_access.devices import DeviceAccess

    monkeypatch.setenv("OCTOP_REMOTE_ACCESS", "1")
    monkeypatch.setenv("OCTOP_REMOTE_ORIGIN", ORIGIN)
    client, server, auth = env
    runs = Runs()
    client._octop_app.state.remote_runs = runs
    key = ec.generate_private_key(ec.SECP256R1())
    grant = await claim(client, key, (await invite(client, auth, [A]))["code"])
    await approve(client, auth, grant)
    devices = DeviceAccess(server.services.db)
    relay_tls, outbound, gateway_tls, phone_tls = contexts(tmp_path)

    async with asyncio.timeout(20), relay.loopback_relay(relay_tls) as route:
        # No desktop, no handshake or queued phone actions.
        with pytest.raises((ConnectionError, InvalidHandshake)):
            async with connect(route.phone_url + URL + "/connect", origin=ORIGIN, ssl=phone_tls):
                pytest.fail("offline")
        with pytest.raises((ConnectionError, InvalidHandshake, ssl.SSLError)):
            # The phone trusts only the desktop gateway. The relay certificate must not suffice.
            async with connect(route.registration_url, origin=ORIGIN, ssl=phone_tls):
                pytest.fail("relay impersonated the desktop")
        async with (
            relay.desktop_link(route.registration_port, outbound, gateway_tls, devices, runs),
            connect(route.phone_url + URL + "/connect", origin=ORIGIN, ssl=phone_tls) as ws,
        ):

            class Browser:
                async def receive_json(self):
                    return json.loads(await ws.recv())

            await ws.send(
                json.dumps(
                    {
                        "type": "authenticate",
                        "device_id": grant["device_id"],
                        "signature": await proof(Browser(), key),
                    }
                )
            )
            ready = json.loads(await ws.recv())
            assert ready["path"] == "relay"
            assert [target["target_id"] for target in ready["targets"]] == ["T1"]
            await ws.send(json.dumps({**REQUEST, "type": "snapshot"}))
            assert json.loads(await ws.recv())["snapshot"]["run_id"] == "R3"
            response = await client.delete(URL + "/devices/" + grant["device_id"], headers=auth)
            assert response.status_code == 200
            assert json.loads(await ws.recv())["code"] == "revoked"
        for path, origin in [
            ("/api/auth/device/token", ORIGIN),
            ("/api/remote/connect", "https://other.example"),
        ]:
            async with relay.desktop_link(
                route.registration_port, outbound, gateway_tls, devices, runs
            ):
                with pytest.raises((ConnectionClosed, InvalidHandshake, ConnectionError)):
                    async with connect(route.phone_url + path, origin=origin, ssl=phone_tls) as ws:
                        await ws.recv()
                        pytest.fail("unexpected channel")


async def test_relay_refuses_unauthenticated_registration(tmp_path):

    relay_tls, outbound, _, _ = contexts(tmp_path)
    async with relay.loopback_relay(relay_tls) as route:
        no_client_cert = ssl.create_default_context(cafile=tmp_path / "relay.crt")
        with pytest.raises((ConnectionError, InvalidHandshake, ssl.SSLError)):
            async with connect(route.registration_url, ssl=no_client_cert):
                pytest.fail("accepted a relay registration without desktop credentials")
    relay_tls.verify_mode = ssl.CERT_NONE
    with pytest.raises(ValueError):
        async with relay.loopback_relay(relay_tls):
            pytest.fail("registration must require mTLS")
    assert outbound.check_hostname


@pytest.mark.parametrize(
    "host", ["0.0.0.0", "8.8.8.8", "::", "localhost", "192.168.1.20:80", "127.0.0.1/foo"]
)
async def test_never_bind_a_wildcard_or_public_phone_listener(host, tmp_path):
    tls, *_ = contexts(tmp_path)
    with pytest.raises(ValueError, match="phone"):
        async with relay.loopback_relay(tls, phone_bind=host):
            pytest.fail("invalid listener opened")


def test_phone_bind_accepts_only_an_explicit_local_private_address():
    assert relay.phone_address("127.0.0.1") == "127.0.0.1"
    assert relay.phone_address("192.168.1.14") == "192.168.1.14"
    assert relay.phone_address("10.10.10.8") == "10.10.10.8"
