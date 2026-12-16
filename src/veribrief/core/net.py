"""Public-host resolution guard for SSRF-sensitive callers (stdlib only)."""

from __future__ import annotations

import ipaddress
import socket

_ERROR = "Host does not resolve to public addresses"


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
