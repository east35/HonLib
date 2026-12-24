import re
from pathlib import Path
from urllib.parse import urljoin, urlparse

import requests
from bs4 import BeautifulSoup

UA = "HonLib (self-hosted ebook library)"
BASE = "https://standardebooks.org"


class Cancelled(Exception):
    pass


def match(url):
    try:
        parts = urlparse(url)
        return parts.scheme == "https" and parts.netloc.lower() in {"standardebooks.org", "www.standardebooks.org"}
    except Exception:
        return False


def _safe_name(name):
    name = re.sub(r"[^A-Za-z0-9._ -]+", "", name).strip(" .")
    return name or "standard-ebooks-download.epub"


def _download_url(page_url, log):
    r = requests.get(page_url, headers={"User-Agent": UA}, timeout=30)
    r.raise_for_status()
    soup = BeautifulSoup(r.text, "html.parser")
    candidates = []
    for a in soup.find_all("a", href=True):
        href = a["href"]
        text = a.get_text(" ", strip=True).lower()
        if ".epub" in href.lower() and "kepub" not in href.lower() and "advanced" not in text:
            candidates.append(href)
    if not candidates:
        raise ValueError("No EPUB download link found on Standard Ebooks page")
    href = candidates[0]
    href = urljoin(BASE, href)
    log(f"Found EPUB: {href}")
    return href


def _open_book(url):
    """The response holding the book itself. The site first answers with a page
    of thanks that sends the browser on to a one-time link; go where it says."""
    for _ in range(3):
        r = requests.get(url, headers={"User-Agent": UA}, stream=True, timeout=60)
        try:
            r.raise_for_status()
            if "html" not in r.headers.get("content-type", "").lower():
                return r
            meta = BeautifulSoup(r.text, "html.parser").find("meta", attrs={"http-equiv": re.compile("^refresh$", re.I)})
            onward = re.search(r"url\s*=\s*['\"]?([^'\"]+)", (meta.get("content") or "") if meta else "", re.I)
        except BaseException:
            r.close()
            raise
        r.close()
        if not onward:
            break
        url = urljoin(url, onward.group(1).strip())
        if not match(url):
            break
    raise ValueError("Standard Ebooks sent a web page instead of the book. Download it in your browser and upload it here.")


def download(url, out, log=print, stop=None):
    if not match(url):
        raise ValueError("Unsupported URL")
    stop = stop or (lambda: False)
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    epub_url = url if urlparse(url).path.lower().endswith(".epub") else _download_url(url, log)
    if not match(epub_url):
        raise ValueError("The download link leads away from Standard Ebooks")
    filename = _safe_name(Path(urlparse(epub_url).path).name or "standard-ebooks.epub")
    if not filename.lower().endswith(".epub"):
        filename += ".epub"
    dest = out / filename
    tmp = dest.with_suffix(dest.suffix + ".part")
    try:
        with _open_book(epub_url) as r:
            total = int(r.headers.get("content-length") or 0)
            seen = 0
            with tmp.open("wb") as f:
                for chunk in r.iter_content(chunk_size=1024 * 256):
                    if stop():
                        raise Cancelled("cancelled")
                    if not chunk:
                        continue
                    f.write(chunk)
                    seen += len(chunk)
                    if total:
                        log(f"Downloaded {min(1, seen / total):.0%}")
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    tmp.replace(dest)
    log(f"Saved {dest.name}")
    return dest
