"""Fetching cover pictures: only ones a cover search found, only from the
public internet, and only up to a set size."""

import ipaddress
import socket
import threading
import time
from collections import OrderedDict
from urllib.parse import urljoin, urlsplit

import certifi
import urllib3

MAX_BYTES = 10 * 1024 * 1024
MAX_REDIRECTS = 5
TIME_LIMIT = 20
MIME_TYPES = {"image/jpeg", "image/png", "image/webp", "image/gif"}

_found = OrderedDict()
_lock = threading.Lock()


def remember(urls):
    """Record what a search returned. In memory: after a restart, search again."""
    with _lock:
        for url in urls:
            _found[url] = True
            _found.move_to_end(url)
        while len(_found) > 1000:
            _found.popitem(last=False)


def _public_addresses(host, port):
    addresses = []
    for info in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM):
        ip = ipaddress.ip_address(info[4][0].split("%")[0])
        ip = getattr(ip, "ipv4_mapped", None) or ip
        if not ip.is_global or ip.is_multicast:
            raise ValueError("Cover address is not public")
        addresses.append(str(ip))
    if not addresses:
        raise ValueError("Cover address not found")
    return addresses


def _open(url, deadline):
    parts = urlsplit(url)
    if parts.scheme != "https" or not parts.hostname or parts.username is not None:
        raise ValueError("Unsupported cover URL")
    host, port = parts.hostname, parts.port or 443
    # Connect to the very address that was checked. Looking the name up again
    # would let its owner answer with a private one the second time.
    address = _public_addresses(host, port)[0]
    pool = urllib3.HTTPSConnectionPool(
        address, port, server_hostname=host, assert_hostname=host,
        cert_reqs="CERT_REQUIRED", ca_certs=certifi.where(), maxsize=1,
    )
    target = (parts.path or "/") + (f"?{parts.query}" if parts.query else "")
    return pool.request(
        "GET", target, redirect=False, retries=False, preload_content=False,
        headers={"Host": parts.netloc, "User-Agent": "ebook-library/1.0", "Accept": "image/*"},
        timeout=urllib3.Timeout(total=max(1, deadline - time.monotonic())),
    )


def fetch(url):
    """(content, mime) of a cover. ValueError or a network error otherwise."""
    with _lock:
        if url not in _found:
            raise ValueError("That cover isn't from a search. Search for covers again.")
    deadline = time.monotonic() + TIME_LIMIT
    for _ in range(MAX_REDIRECTS + 1):
        response = _open(url, deadline)
        try:
            if response.status in (301, 302, 303, 307, 308) and response.headers.get("location"):
                url = urljoin(url, response.headers["location"])
                continue
            if response.status != 200:
                raise ValueError(f"Cover server answered {response.status}")
            content = bytearray()
            for chunk in response.stream(65536, decode_content=True):
                content += chunk
                if len(content) > MAX_BYTES:
                    raise ValueError("Cover is too large")
                if time.monotonic() > deadline:
                    raise ValueError("Cover took too long")
        finally:
            response.close()
        content = bytes(content)
        mime = response.headers.get("content-type", "").split(";")[0].strip().lower()
        if mime not in MIME_TYPES and not content.startswith((b"\xff\xd8", b"\x89PNG", b"RIFF")):
            raise ValueError("Cover URL did not return an image")
        return content, mime if mime in MIME_TYPES else "image/jpeg"
    raise ValueError("Cover redirected too often")
