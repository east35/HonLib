import base64
import hashlib
import mimetypes
import os
import posixpath
import re
import shutil
import threading
import time
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

import ebooklib
from ebooklib import epub
from lxml import etree
from functools import lru_cache


KEY_META = "honlib:key"
_IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp", "image/gif"}
_IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif"}
_CACHE_TTL = 600
_cache_lock = threading.Lock()
_scan_lock = threading.Lock()
_cache = {"root": None, "at": 0, "books": None}


def book_id_for_relpath(relpath):
    return hashlib.sha256(relpath.encode("utf-8")).hexdigest()[:16]


def book_key_for(meta):
    """Identity of a book that survives its file being renamed or re-shelved.

    A book's id is a hash of its path, so it changes whenever the file moves.
    Anything that has to outlive that (a passage quoted from the book) refers to
    this key instead: the EPUB's own identifier, or its title and author when it
    declares none.
    """
    identifier = " ".join(str(meta.get("identifier") or "").split())
    if identifier:
        return f"id:{identifier}"
    # A book with no identifier that HonLib has since edited keeps the key it
    # had, or its passages would lose it.
    if meta.get("kept_key"):
        return meta["kept_key"]
    part = lambda value: " ".join(str(value or "").split()).casefold()
    # The name as the file has it, not as HonLib shows it.
    return f"ta:{part(meta.get('title'))}|{part(meta.get('raw_author') or meta.get('author'))}"


def _safe_relpath(root, path):
    root = Path(root).resolve()
    path = Path(path).resolve()
    if root not in path.parents and path != root:
        raise ValueError("path escapes library root")
    return path.relative_to(root).as_posix()


def resolve_book_path(root, relpath):
    root = Path(root).resolve()
    candidate = (root / relpath).resolve()
    if root not in candidate.parents and candidate != root:
        raise ValueError("path escapes library root")
    if candidate.suffix.lower() != ".epub" or not candidate.is_file():
        raise FileNotFoundError(relpath)
    return candidate


def find_book_by_id(root, book_id):
    for book in scan_library(root, use_cache=True):
        if book["id"] == book_id:
            return book
    raise FileNotFoundError(book_id)


def _first_meta(book, name):
    vals = book.get_metadata("DC", name)
    if vals:
        value = vals[0][0]
        return str(value).strip() if value is not None else None
    return None


def _local(tag):
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def _series_from_opf(root):
    """(series, index) from a package document, or (None, None).

    Read from the XML rather than through ebooklib, which only sees a calibre
    <meta> in the OPF namespace and never sees EPUB 3's belongs-to-collection.
    """
    metas = [el for el in root.iter() if _local(el.tag) == "meta"]

    def calibre(name):
        for el in metas:
            if name in (el.get("name"), el.get("property")):
                value = " ".join((el.get("content") or el.text or "").split())
                if value:
                    return value
        return None

    series = calibre("calibre:series")
    if series:
        return series, calibre("calibre:series_index")
    refined = {}
    for el in metas:
        if el.get("refines"):
            refined.setdefault(el.get("refines").lstrip("#"), {})[el.get("property")] = (el.text or "").strip()
    found = []
    for el in metas:
        name = " ".join((el.text or "").split())
        if el.get("property") == "belongs-to-collection" and name:
            details = refined.get(el.get("id"), {}) if el.get("id") else {}
            found.append((details.get("collection-type") != "series", name, details.get("group-position")))
    if not found:
        return None, None
    _, series, index = min(found, key=lambda item: item[0])
    return series, index or calibre("calibre:series_index")


# ---- Author names ----------------------------------------------------------
# Authors are always "Last, First". static/journal-store.js compares names the
# same way (authorKey); keep the two in step.

_NAME_PARTICLES = {"da", "de", "del", "della", "den", "der", "di", "du", "la", "le", "ten", "ter", "van", "von"}
_NAME_SUFFIX = re.compile(r"^(?:jr|sr|ii|iii|iv)\.?$", re.IGNORECASE)
_NOT_A_PERSON = re.compile(
    r"\b(?:unknown|anonymous|various|editors?|books|press|publishing|publishers|inc|ltd|llc|team|staff|studios?|magazine)\b",
    re.IGNORECASE)


def _one_author(name):
    # "J.R.R. Tolkien" and "J. R. R. Tolkien" are the same person.
    name = re.sub(r"\b([A-Z])\.(?=[A-Z])", r"\1. ", name)
    if "," in name:
        parts = [part.strip() for part in name.split(",") if part.strip()]
        if len(parts) == 2 and _NAME_SUFFIX.match(parts[1]):
            return f"{_one_author(parts[0])}, {parts[1]}"
        return ", ".join(parts)
    words = name.split()
    if len(words) < 2:
        return name
    suffix = f", {words.pop()}" if len(words) > 2 and _NAME_SUFFIX.match(words[-1]) else ""
    last = len(words) - 1
    while last > 1 and words[last - 1].lower() in _NAME_PARTICLES:
        last -= 1
    return f"{' '.join(words[last:])}, {' '.join(words[:last])}{suffix}"


def author_list(value):
    value = " ".join(str(value or "").split()).strip(" ;")
    if not value:
        return []
    if _NOT_A_PERSON.search(value):
        return [value]
    return [_one_author(part.strip()) for part in re.split(r";|\s&\s|\sand\s", value) if part.strip()]


def author_name(value):
    return " & ".join(author_list(value))


def author_key(value):
    """Identity of an author however the name is ordered or punctuated."""
    return re.sub(r"[\W_]+", " ", author_name(value)).strip().casefold()


def _cover_item(book):
    for item in book.get_items():
        try:
            if item.get_type() == ebooklib.ITEM_IMAGE and item.get_media_type() in _IMAGE_TYPES:
                props = getattr(item, "properties", []) or []
                if "cover-image" in props:
                    return item
        except Exception:
            pass
    cover_meta = book.get_metadata("OPF", "cover")
    if cover_meta:
        cover_id = cover_meta[0][1].get("content") if len(cover_meta[0]) > 1 else None
        if cover_id:
            item = book.get_item_with_id(cover_id)
            if item is not None:
                return item
    for item in book.get_items():
        try:
            media = item.get_media_type()
            name = item.get_name().lower()
            if media in _IMAGE_TYPES and "cover" in posixpath.basename(name):
                return item
        except Exception:
            pass
    for item in book.get_items():
        try:
            if item.get_type() == ebooklib.ITEM_IMAGE and item.get_media_type() in _IMAGE_TYPES:
                return item
        except Exception:
            pass
    return None


def _unique_identifier(path):
    """The identifier the package declares as its own: the dc:identifier that
    its `unique-identifier` attribute names, or failing that the first one.

    Read from the OPF directly. ebooklib keeps only whichever identifier it
    happened to see last, and the reader (foliate) resolves it this way, so a
    device can work out the same key from the book alone.
    """
    try:
        with zipfile.ZipFile(path) as zf:
            root = ET.fromstring(zf.read(_opf_path(zf)))
    except Exception:
        return None
    wanted = root.get("unique-identifier")
    first = None
    for el in root.iter(f"{{{epub.NAMESPACES['DC']}}}identifier"):
        text = " ".join((el.text or "").split())
        if not text:
            continue
        if wanted and el.get("id") == wanted:
            return text
        if first is None:
            first = text
    return first


def read_book_metadata(path):
    path = Path(path)
    title = path.stem
    author = "Unknown Author"
    series = None
    series_index = None
    genre = None
    identifier = None
    cover_mime = None
    has_cover = False
    try:
        book = epub.read_epub(str(path), options={"ignore_ncx": True})
        title = _first_meta(book, "title") or title
        author = _first_meta(book, "creator") or author
        genre = _first_meta(book, "subject")
        item = _cover_item(book)
        if item is not None:
            cover_mime = item.get_media_type() or mimetypes.guess_type(item.get_name())[0] or "image/jpeg"
            has_cover = True
    except Exception:
        pass
    if not has_cover:
        try:
            _, cover_mime = _zip_cover(path)
            has_cover = True
        except Exception:
            pass
    kept_key = None
    try:
        with zipfile.ZipFile(path) as zf:
            opf = ET.fromstring(zf.read(_opf_path(zf)))
        series, series_index = _series_from_opf(opf)
        kept_key = next((el.get("content") for el in opf.iter()
                         if _local(el.tag) == "meta" and el.get("name") == KEY_META), None)
    except Exception:
        pass
    if series and not series_index:
        # Filed by HonLib as "03 - Title.epub".
        numbered = re.match(r"^(\d+(?:\.\d+)?) - ", path.name)
        series_index = numbered.group(1) if numbered else None
    identifier = _unique_identifier(path)
    return {"title": title, "author": author_name(author), "raw_author": author, "kept_key": kept_key, "series": series, "series_index": series_index, "genre": genre, "identifier": identifier, "club_id": read_club_id(path), "cover_mime": cover_mime, "has_cover": has_cover}


def read_cover(path):
    try:
        book = epub.read_epub(str(path), options={"ignore_ncx": True})
        item = _cover_item(book)
        if item is not None:
            mime = item.get_media_type() or mimetypes.guess_type(item.get_name())[0] or "image/jpeg"
            return item.get_content(), mime
    except Exception:
        pass
    return _zip_cover(path)


def _zip_cover(path):
    with zipfile.ZipFile(path) as zf:
        images = [
            n for n in zf.namelist()
            if not n.endswith("/") and Path(n).suffix.lower() in _IMAGE_EXTS
        ]
        if not images:
            raise FileNotFoundError("cover")
        preferred = [
            n for n in images
            if "cover" in Path(n).name.lower() or "_cvi" in Path(n).name.lower() or "cvi." in Path(n).name.lower()
        ]
        name = sorted(preferred or images)[0]
        mime = mimetypes.guess_type(name)[0] or "image/jpeg"
        return zf.read(name), mime


_THUMB_MAX = (400, 600)


def cover_thumbnail(path, cache_dir, max_dim=_THUMB_MAX):
    """Return (bytes, mime, etag) for a resized, JPEG-encoded cover thumbnail.

    Results are cached on disk keyed by the source file's path + mtime, so a
    cover is only extracted and re-encoded once. Falls back to the raw cover if
    Pillow is unavailable or decoding fails.
    """
    path = Path(path)
    mtime = int(path.stat().st_mtime)
    key = hashlib.sha1(f"{path}:{mtime}".encode()).hexdigest()
    cache_dir = Path(cache_dir)
    cache_file = cache_dir / f"{key}.jpg"

    if cache_file.exists():
        return cache_file.read_bytes(), "image/jpeg", key

    content, mime = read_cover(path)
    try:
        from io import BytesIO
        from PIL import Image

        img = Image.open(BytesIO(content))
        img.load()
        if img.mode not in ("RGB", "L"):
            background = Image.new("RGB", img.size, (255, 255, 255))
            img = img.convert("RGBA")
            background.paste(img, mask=img.split()[-1])
            img = background
        else:
            img = img.convert("RGB")
        img.thumbnail(max_dim, Image.LANCZOS)
        buf = BytesIO()
        img.save(buf, format="JPEG", quality=82, optimize=True, progressive=True)
        data = buf.getvalue()
    except Exception:
        return content, mime, key

    try:
        cache_dir.mkdir(parents=True, exist_ok=True)
        tmp = cache_file.with_suffix(".tmp")
        tmp.write_bytes(data)
        tmp.replace(cache_file)
    except Exception:
        pass
    return data, "image/jpeg", key


def is_valid_epub(path):
    path = Path(path)
    if path.suffix.lower() != ".epub":
        return False
    try:
        with path.open("rb") as f:
            if f.read(4) != b"PK\x03\x04":
                return False
        with zipfile.ZipFile(path) as zf:
            return "mimetype" in zf.namelist() and zf.read("mimetype").strip() == b"application/epub+zip"
    except Exception:
        return False


_file_hashes = {}  # path -> ((size, mtime_ns), sha256)


def _file_facts(path):
    """Size and contents hash of a book's file. A device that keeps its own
    copies tells by them what is new, what was only renamed and whether a
    download arrived whole. Read again only when the file changed."""
    try:
        st = path.stat()
        stamp = (st.st_size, st.st_mtime_ns)
        known = _file_hashes.get(str(path))
        if not known or known[0] != stamp:
            with path.open("rb") as f:
                known = _file_hashes[str(path)] = (stamp, hashlib.file_digest(f, "sha256").hexdigest())
        return {"size": st.st_size, "sha256": known[1]}
    except OSError:
        return {}


def _scan_library_uncached(root):
    root = Path(root).resolve()
    if not root.is_dir():
        return []
    books = []
    for path in sorted(root.rglob("*.epub")):
        if not path.is_file():
            continue
        rel = _safe_relpath(root, path)
        meta = read_book_metadata(path)
        book_id = book_id_for_relpath(rel)
        parent = path.parent.name if path.parent != root else "Library"
        books.append({
            "id": book_id,
            "key": book_key_for(meta),
            **_file_facts(path),
            "path": rel,
            "filename": path.name,
            # Staging makes its final metadata/cover edit immediately before
            # moving the EPUB here, so mtime is HonLib's import timestamp.
            "added_at": int(path.stat().st_mtime),
            "group": parent,
            "title": meta["title"],
            "author": meta["author"],
            "authors": author_list(meta["author"]),
            "series": meta["series"],
            "series_index": meta["series_index"],
            "genre": meta["genre"],
            "club_id": meta["club_id"],
            "has_cover": meta["has_cover"],
            "cover_url": f"/api/book/{book_id}/cover" if meta["has_cover"] else None,
        })
    return books


def scan_library(root, use_cache=False):
    root = Path(root).resolve()
    now = time.time()
    if use_cache:
        with _cache_lock:
            if _cache["root"] == str(root) and _cache["books"] is not None and now - _cache["at"] < _CACHE_TTL:
                return list(_cache["books"])
    with _scan_lock:
        with _cache_lock:
            if _cache["root"] == str(root) and _cache["books"] is not None and now - _cache["at"] < _CACHE_TTL:
                return list(_cache["books"])
        books = _scan_library_uncached(root)
    with _cache_lock:
        _cache.update({"root": str(root), "at": now, "books": list(books)})
    return books


def refresh_library(root):
    with _cache_lock:
        _cache.update({"root": None, "at": 0, "books": None})
    return scan_library(root, use_cache=False)


def group_books(books):
    groups = []
    by_group = {}
    for book in books:
        group = book.get("group") or "Library"
        if group not in by_group:
            by_group[group] = {"name": group, "books": []}
            groups.append(by_group[group])
        by_group[group]["books"].append(book)
    return groups


def warm_cover_cache(root, cache_dir):
    """Pre-generate cover thumbnails for every book so first page loads are
    instant. Safe to run in a background thread; skips covers already cached
    and ignores per-book failures."""
    count = 0
    for book in scan_library(root, use_cache=True):
        if not book.get("has_cover"):
            continue
        try:
            path = resolve_book_path(root, book["path"])
            cover_thumbnail(path, cache_dir)
            count += 1
        except Exception:
            continue
    return count


def data_uri_for_cover(path):
    content, mime = read_cover(path)
    return f"data:{mime};base64,{base64.b64encode(content).decode('ascii')}"


def _opf_path(zf):
    rootfile = ET.fromstring(zf.read("META-INF/container.xml"))
    ns = {"c": "urn:oasis:names:tc:opendocument:xmlns:container"}
    el = rootfile.find(".//c:rootfile[@media-type='application/oebps-package+xml']", ns)
    if el is None:
        el = rootfile.find(".//c:rootfile", ns)
    if el is None or not el.get("full-path"):
        raise FileNotFoundError("OPF package document")
    return el.get("full-path")


def _opf_dir(opf_name):
    parent = posixpath.dirname(opf_name)
    return f"{parent}/" if parent else ""


def _cover_href(opf_root, opf_name):
    metadata = opf_root.find(f"{{{epub.NAMESPACES['OPF']}}}metadata")
    manifest = opf_root.find(f"{{{epub.NAMESPACES['OPF']}}}manifest")
    if manifest is None:
        return None
    cover_id = None
    if metadata is not None:
        for child in metadata:
            if child.tag.endswith("meta") and child.get("name") == "cover" and child.get("content"):
                cover_id = child.get("content")
                break
    for item in manifest:
        media = item.get("media-type")
        props = item.get("properties", "")
        href = item.get("href")
        if not href:
            continue
        if cover_id and item.get("id") == cover_id:
            return posixpath.normpath(_opf_dir(opf_name) + href)
        if media in _IMAGE_TYPES and "cover-image" in props.split():
            return posixpath.normpath(_opf_dir(opf_name) + href)
    for item in manifest:
        href = item.get("href")
        media = item.get("media-type")
        if href and media in _IMAGE_TYPES and "cover" in posixpath.basename(href).lower():
            return posixpath.normpath(_opf_dir(opf_name) + href)
    return None


def _rewrite_epub(path, transform):
    path = Path(path)
    tmp = path.with_name(f".{path.name}.tmp")
    try:
        with zipfile.ZipFile(path, "r") as src:
            updates = transform(src)
            with zipfile.ZipFile(tmp, "w") as dst:
                for info in src.infolist():
                    data = updates.get(info.filename)
                    if data is None:
                        data = src.read(info.filename)
                    dst.writestr(info, data)
        shutil.move(str(tmp), str(path))
    except Exception:
        try:
            tmp.unlink()
        except Exception:
            pass
        raise


def write_book_metadata(path, title=None, author=None, series=None, series_index=None):
    """Update a book's own metadata. None leaves a field as it is; an empty
    series removes the book from its series.

    lxml keeps the document's namespaces and prefixes as they were. ElementTree
    renames them, after which other readers stop seeing some of the metadata.
    """
    clean = lambda value: " ".join(str(value or "").split())
    before = read_book_metadata(path)
    keep_key = None if before["identifier"] else book_key_for(before)
    opf_ns, dc_ns = epub.NAMESPACES["OPF"], epub.NAMESPACES["DC"]

    def transform(src):
        opf_name = _opf_path(src)
        parser = etree.XMLParser(resolve_entities=False, no_network=True)
        root = etree.fromstring(src.read(opf_name), parser)
        metadata = next((el for el in root.iter() if _local(el.tag) == "metadata"), None)
        if metadata is None:
            metadata = etree.Element(f"{{{opf_ns}}}metadata")
            root.insert(0, metadata)
        metas = lambda: [el for el in metadata.iter() if _local(el.tag) == "meta"]

        def set_dc(name, value):
            el = next(metadata.iter(f"{{{dc_ns}}}{name}"), None)
            if el is None:
                el = etree.SubElement(metadata, f"{{{dc_ns}}}{name}", nsmap={"dc": dc_ns})
            el.text = value
            return el

        if clean(title):
            set_dc("title", clean(title))
        if clean(author):
            value = author_name(author)
            creator = set_dc("creator", value)
            file_as = f"{{{opf_ns}}}file-as"
            if creator.get(file_as) is not None:
                creator.set(file_as, value)
            for el in metas():
                if creator.get("id") and el.get("refines") == f"#{creator.get('id')}" and el.get("property") == "file-as":
                    el.text = value
        if series is not None:
            gone = [el for el in metas()
                    if {el.get("name"), el.get("property")} & {"calibre:series", "calibre:series_index", "belongs-to-collection"}]
            ids = {f"#{el.get('id')}" for el in gone if el.get("id")}
            gone += [el for el in metas() if el.get("refines") in ids]
            for el in gone:
                el.getparent().remove(el)
            if clean(series):
                etree.SubElement(metadata, f"{{{opf_ns}}}meta", name="calibre:series", content=clean(series))
                if clean(series_index):
                    etree.SubElement(metadata, f"{{{opf_ns}}}meta", name="calibre:series_index", content=clean(series_index))
        if keep_key and not any(el.get("name") == KEY_META for el in metas()):
            etree.SubElement(metadata, f"{{{opf_ns}}}meta", name=KEY_META, content=keep_key)
        return {opf_name: etree.tostring(root.getroottree(), encoding="utf-8", xml_declaration=True)}
    _rewrite_epub(path, transform)
    return read_book_metadata(path)


def _existing_cover_member(zf):
    """Zip member the reader treats as the cover, matching _zip_cover's pick.

    Used to replace covers in epubs whose OPF doesn't declare a cover-image
    href (so _cover_href returns None) but that still ship a cover image.
    """
    images = [
        n for n in zf.namelist()
        if not n.endswith("/") and Path(n).suffix.lower() in _IMAGE_EXTS
    ]
    if not images:
        return None
    preferred = [
        n for n in images
        if "cover" in Path(n).name.lower() or "_cvi" in Path(n).name.lower() or "cvi." in Path(n).name.lower()
    ]
    return sorted(preferred or images)[0]


def replace_book_cover(path, content):
    path = Path(path)
    def transform(src):
        opf_name = _opf_path(src)
        opf_root = ET.fromstring(src.read(opf_name))
        href = _cover_href(opf_root, opf_name)
        if not href:
            # OPF doesn't declare a cover image; fall back to the image the
            # reader actually displays so the chosen cover still takes effect.
            href = _existing_cover_member(src)
        if not href:
            raise FileNotFoundError("cover image")
        return {href: content}
    _rewrite_epub(path, transform)
    return read_book_metadata(path)


# ---- Book club ------------------------------------------------------------
# A book club book carries a hidden <meta name="honlib:club"> in its OPF. Both
# readers get a byte-identical copy of the file, so the tag (and the chapter
# list worked out below) is the same on both sides, whatever either of them
# later renames the file to.

CLUB_META = "honlib:club"
_CLUB_ID = re.compile(r"^[A-Za-z0-9-]{8,64}$")
_SPINE_STEP = re.compile(r"^epubcfi\(/6/(\d+)")


def _opf_root(zf):
    name = _opf_path(zf)
    return name, ET.fromstring(zf.read(name))


def read_club_id(path):
    try:
        with zipfile.ZipFile(path) as zf:
            _, root = _opf_root(zf)
    except Exception:
        return None
    for el in root.iter():
        if el.tag.endswith("meta") and el.get("name") == CLUB_META:
            value = (el.get("content") or "").strip()
            return value if _CLUB_ID.match(value) else None
    return None


_CLUB_META_TAG = re.compile(rb'\s*<(?:[\w-]+:)?meta\b[^>]*\bname\s*=\s*["\']honlib:club["\'][^>]*?/>')
_METADATA_CLOSE = re.compile(rb"</((?:[\w-]+:)?)metadata\s*>")


def write_club_id(path, club_id):
    """Tag a book as a club book.

    Done as a one-line text insertion rather than an XML round trip: re-
    serialising the OPF renames its elements (meta becomes opf:meta), and the
    EPUB reader then stops seeing calibre's series metadata.
    """
    if not _CLUB_ID.match(str(club_id or "")):
        raise ValueError("invalid club id")

    def transform(src):
        opf_name = _opf_path(src)
        data = _CLUB_META_TAG.sub(b"", src.read(opf_name))
        closes = list(_METADATA_CLOSE.finditer(data))
        if not closes:
            raise ValueError("EPUB has no metadata section")
        close = closes[0]
        tag = f'<{close.group(1).decode()}meta name="{CLUB_META}" content="{club_id}"/>'.encode()
        return {opf_name: data[:close.start()] + tag + data[close.start():]}
    _retag(path, transform)


def remove_club_id(path):
    def transform(src):
        opf_name = _opf_path(src)
        return {opf_name: _CLUB_META_TAG.sub(b"", src.read(opf_name))}
    _retag(path, transform)


def _retag(path, transform):
    """It isn't a new book afterwards, so it keeps its date. The microsecond
    tells what is remembered about the file by its date that it did change."""
    before = Path(path).stat()
    _rewrite_epub(path, transform)
    os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns + 1000))


def same_text(a, b):
    """Whether two files hold the same pages in the same order, so that a place
    or a highlight in one means the same in the other. Their details, covers and
    club tags may differ."""
    def pages(path):
        with zipfile.ZipFile(path) as zf:
            opf_name, root = _opf_root(zf)
            base = posixpath.dirname(opf_name)
            items = {i.get("id"): i.get("href") for i in root.iter() if _local(i.tag) == "item"}
            return [hashlib.sha256(zf.read(_strip_href(base, items[ref.get("idref")]))).digest()
                    for ref in root.iter() if _local(ref.tag) == "itemref"]
    try:
        mine = pages(a)
        return bool(mine) and mine == pages(b)
    except Exception:
        return False


def _strip_href(base_dir, href):
    href = (href or "").split("#", 1)[0]
    return posixpath.normpath(posixpath.join(base_dir, href)) if href else ""


def _nav_entries(zf, nav_name):
    root = ET.fromstring(zf.read(nav_name))
    base = posixpath.dirname(nav_name)
    toc = None
    for el in root.iter():
        if _local(el.tag) == "nav" and "toc" in (el.get("{http://www.idpf.org/2007/ops}type") or el.get("epub:type") or "").split():
            toc = el
            break
    if toc is None:
        toc = next((el for el in root.iter() if _local(el.tag) == "nav"), None)
    if toc is None:
        return []
    out = []
    for a in toc.iter():
        if _local(a.tag) == "a" and a.get("href"):
            label = " ".join("".join(a.itertext()).split())
            out.append((label, _strip_href(base, a.get("href"))))
    return out


def _ncx_entries(zf, ncx_name):
    root = ET.fromstring(zf.read(ncx_name))
    base = posixpath.dirname(ncx_name)
    out = []
    for point in root.iter():
        if _local(point.tag) != "navPoint":
            continue
        label, src = "", ""
        for child in point:
            if _local(child.tag) == "navLabel":
                label = " ".join("".join(child.itertext()).split())
            elif _local(child.tag) == "content":
                src = child.get("src") or ""
        if src:
            out.append((label, _strip_href(base, src)))
    return out


@lru_cache(maxsize=64)
def _chapters_cached(path, size, mtime_ns):
    with zipfile.ZipFile(path) as zf:
        opf_name, root = _opf_root(zf)
        base = posixpath.dirname(opf_name)
        manifest = {}
        nav_name = None
        for item in root.iter():
            if _local(item.tag) == "item" and item.get("id") and item.get("href"):
                full = _strip_href(base, item.get("href"))
                manifest[item.get("id")] = full
                if "nav" in (item.get("properties") or "").split():
                    nav_name = full
        spine_el = next((el for el in root.iter() if _local(el.tag) == "spine"), None)
        spine = []
        if spine_el is not None:
            for ref in spine_el:
                href = manifest.get(ref.get("idref"))
                if href:
                    spine.append(href)
        sizes = []
        for href in spine:
            try:
                sizes.append(zf.getinfo(href).file_size)
            except KeyError:
                sizes.append(0)
        entries = []
        try:
            if nav_name:
                entries = _nav_entries(zf, nav_name)
        except Exception:
            entries = []
        if not entries and spine_el is not None and spine_el.get("toc") in manifest:
            try:
                entries = _ncx_entries(zf, manifest[spine_el.get("toc")])
            except Exception:
                entries = []
    index_of = {href: i for i, href in enumerate(spine)}
    chapters, seen = [], set()
    for label, href in entries:
        spine_index = index_of.get(href)
        # Several entries pointing into one file (a fragment each) can't be
        # told apart by a spine position, so only the first one counts.
        if spine_index is None or spine_index in seen:
            continue
        seen.add(spine_index)
        chapters.append({"label": label or f"Chapter {len(chapters) + 1}", "spine": spine_index})
    chapters.sort(key=lambda c: c["spine"])
    if not chapters:
        chapters = [{"label": f"Part {i + 1}", "spine": i} for i in range(len(spine))]
    return {"chapters": chapters, "sizes": sizes}


def book_chapters(path):
    """The book's table of contents as an ordered list of {label, spine}."""
    path = Path(path)
    st = path.stat()
    try:
        return _chapters_cached(str(path), st.st_size, st.st_mtime_ns)
    except Exception:
        return {"chapters": [], "sizes": []}


def position_chapter(path, cfi=None, percent=None):
    """Index into book_chapters(path) of a reading position, or None.

    The CFI's first spine step says exactly which file the reader is in. When
    there is no CFI (a reader sync it couldn't map), the percentage is placed
    along the spine by file size, which is roughly how readers compute it.
    """
    info = book_chapters(path)
    chapters = info["chapters"]
    if not chapters:
        return None
    spine_index = None
    match = _SPINE_STEP.match(str(cfi or ""))
    if match:
        spine_index = int(match.group(1)) // 2 - 1
    elif isinstance(percent, (int, float)) and info["sizes"] and sum(info["sizes"]):
        target = max(0.0, min(1.0, float(percent))) * sum(info["sizes"])
        running = 0
        spine_index = len(info["sizes"]) - 1
        for i, size in enumerate(info["sizes"]):
            running += size
            if running > target:
                spine_index = i
                break
    if spine_index is None:
        return None
    found = 0
    for i, chapter in enumerate(chapters):
        if chapter["spine"] <= spine_index:
            found = i
    return found
