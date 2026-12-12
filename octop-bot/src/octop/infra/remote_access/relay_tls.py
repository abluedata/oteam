"""Per-launch mutual TLS for the local registration channel, separate from site TLS."""

from __future__ import annotations

import ipaddress
import ssl
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec


def _credentials(root: Path, name: str) -> tuple[Path, Path]:
    key = ec.generate_private_key(ec.SECP256R1())
    identity = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, name)])
    now = datetime.now(UTC)
    leaf = (
        x509.CertificateBuilder()
        .subject_name(identity)
        .issuer_name(identity)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=1))
        .not_valid_after(now + timedelta(days=1))
        .add_extension(
            x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]),
            critical=False,
        )
        .sign(key, hashes.SHA256())
    )
    certificate, private = root / f"{name}.crt", root / f"{name}.key"
    certificate.write_bytes(leaf.public_bytes(serialization.Encoding.PEM))
    private.write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    return certificate, private


def relay_contexts(
    certificate: Path, key: Path
) -> tuple[ssl.SSLContext, ssl.SSLContext, ssl.SSLContext]:
    """Trust only the two newly generated peers on registration. Never install a CA."""
    site = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    site.load_cert_chain(certificate, key)
    with TemporaryDirectory(prefix="oteam-loopback-") as directory:
        relay = _credentials(Path(directory), "relay")
        desktop = _credentials(Path(directory), "desktop")
        server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        server.verify_mode = ssl.CERT_REQUIRED
        server.load_cert_chain(*relay)
        server.load_verify_locations(cafile=desktop[0])
        outbound = ssl.create_default_context(cafile=relay[0])
        outbound.load_cert_chain(*desktop)
    return server, outbound, site


def desktop_contexts(
    certificate: Path, key: Path, relay_ca: Path, computer_cert: Path, computer_key: Path
) -> tuple[ssl.SSLContext, ssl.SSLContext]:
    """Trust a dedicated relay identity and serve the phone site only on this computer."""
    outbound = ssl.create_default_context(cafile=str(relay_ca))
    outbound.load_cert_chain(computer_cert, computer_key)
    site = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    site.load_cert_chain(certificate, key)
    return outbound, site
