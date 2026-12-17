"""Public-host resolution guard for SSRF-sensitive callers (stdlib only)."""

from __future__ import annotations

import ipaddress
import socket
import time
from asyncio import CancelledError
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from threading import Event
from urllib.parse import urlsplit, urlunsplit

_ERROR = "Host does not resolve to public addresses"
Address = ipaddress.IPv4Address | ipaddress.IPv6Address
Resolver = Callable[[str], Iterable[Address | str]]


def pin_request(url: str, resolver: Resolver, *, ascii_host: str) -> tuple[str, str, str]:
    """Return the connect URL, HTTP authority and TLS hostname for a resolved URL."""
    parts = urlsplit(url)
    if not ascii_host or not ascii_host.isascii():
        raise ValueError(_ERROR)
    addresses = [ipaddress.ip_address(address) for address in resolver(ascii_host)]
    if not addresses or any(not _is_public(address) for address in addresses):
        raise ValueError(_ERROR)
    # Prefer IPv4: some hosts resolve a first IPv6 address whose path resets connections.
    ip = next((address for address in addresses if address.version == 4), addresses[0])
    authority = f"[{ascii_host}]" if ":" in ascii_host else ascii_host
    address = f"[{ip}]" if ip.version == 6 else str(ip)
    if parts.port is not None:
        authority = f"{authority}:{parts.port}"
        address = f"{address}:{parts.port}"
    return urlunsplit(parts._replace(netloc=address)), authority, ascii_host


@dataclass(frozen=True)
class RequestBudget:
    deadline: float | None = None
    cancel: Event | None = None

    def timeout(self, configured: float) -> float:
        remaining = self.deadline - time.monotonic() if self.deadline is not None else configured
        if remaining <= 0 or (self.cancel is not None and self.cancel.is_set()):
            raise CancelledError
        return min(configured, remaining)

    def pause(self, seconds: float) -> None:
        if seconds == 0:
            self.timeout(float("inf"))
            return
        wait = self.timeout(seconds)
        if self.cancel is None:
            time.sleep(wait)
        else:
            self.cancel.wait(wait)
        self.timeout(seconds)


def _is_public(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if (
        ip.is_loopback
        or ip.is_private
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
        or not ip.is_global
    ):
        return False
    if isinstance(ip, ipaddress.IPv6Address):
        mapped = ip.ipv4_mapped
        if mapped is not None and not _is_public(mapped):
            return False
    return True


def resolve_public_host(host: str) -> list[ipaddress.IPv4Address | ipaddress.IPv6Address]:
    """Resolve all A/AAAA records for *host*; reject any non-public address.

    Raises ``ValueError`` with a constant message (no host echo) if resolution
    fails, returns nothing, or any address is loopback, private, link-local
    (including ``169.254.169.254``), multicast, reserved, or unspecified,
    including an IPv4-mapped IPv6 form of such an address.
    """
    try:
        entries = socket.getaddrinfo(host, 443)
    except (OSError, UnicodeError, OverflowError):
        raise ValueError(_ERROR) from None
    addresses: list[ipaddress.IPv4Address | ipaddress.IPv6Address] = []
    seen: set[ipaddress.IPv4Address | ipaddress.IPv6Address] = set()
    for entry in entries or ():
        try:
            ip = ipaddress.ip_address(entry[4][0])
        except (IndexError, TypeError, ValueError):
            raise ValueError(_ERROR) from None
        if not _is_public(ip):
            raise ValueError(_ERROR)
        if ip not in seen:
            seen.add(ip)
            addresses.append(ip)
    if not addresses:
        raise ValueError(_ERROR)
    return addresses
