"""Shared: what every HonLib copy on one server has, for the others to add.

The copies meet in one folder (EBOOK_LIB_SHARED_DIR). Each writes only its own
part, and needs no more than to read the others':

    <member>/list.json            its books, who asked for them since when
    <member>/books/<sha256>.epub  the files, named by their contents

A part holds copies, never the library itself, so a private book is simply not
there. On a filesystem that can (btrfs, XFS), a copy takes no space of its own.

Nothing is published until the reader turns Shared on, which leaves time to
mark what should stay private.
"""

import hashlib
import json
import os
import re
import shutil
import threading
import uuid
from pathlib import Path

import club
import library
import shelving

SHARED_DIR = Path(os.environ["EBOOK_LIB_SHARED_DIR"]) if os.environ.get("EBOOK_LIB_SHARED_DIR") else None
MEMBER = club.MEMBER

_SHA = re.compile(r"^[0-9a-f]{64}$")
_FIELDS = ("key", "title", "author", "series", "series_index", "sha256", "added_at", "has_cover")
_FICLONE = 0x40049409
_lock = threading.RLock()


class SettingsUnreadable(Exception):
    """The private marks can't be read, so nothing may be shared by them."""


def enabled():
    return SHARED_DIR is not None and bool(club._MEMBER.match(MEMBER))


def own_folder():
    return SHARED_DIR / MEMBER


# ---- What stays private ----------------------------------------------------

def load_settings(path):
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        return {"on": data["on"] is True, "books": list(data["books"]), "series": list(data["series"])}
    except FileNotFoundError:
        return {"on": False, "books": [], "series": []}
    except (OSError, ValueError, KeyError, TypeError) as e:
        raise SettingsUnreadable(str(path)) from e


def change_settings(path, change):
    with _lock:
        settings = load_settings(path)
        change(settings)
        _write_json(Path(path), settings)
        return settings


def _series_key(book):
    return shelving.folder_key(book.get("series"))


def private_by(book, settings):
    """(the book itself is private, its series is)."""
    return book.get("key") in settings["books"], bool(_series_key(book)) and _series_key(book) in settings["series"]


def set_private(settings, book, *, only_book=None, series=None):
    for name, value, on in (("books", book["key"], only_book), ("series", _series_key(book), series)):
        if on is None or not value:
            continue
        rest = [v for v in settings[name] if v != value]
        settings[name] = rest + [value] if on else rest


# ---- This copy's part ------------------------------------------------------

def _write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex[:8]}.tmp")
    try:
        with tmp.open("w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def copy_file(src, dest):
    """Copy without using space where the filesystem can, else in full."""
    with open(src, "rb") as a, open(dest, "wb") as b:
        try:
            import fcntl
            fcntl.ioctl(b.fileno(), _FICLONE, a.fileno())
        except (ImportError, OSError):
            shutil.copyfileobj(a, b, 1024 * 1024)


def publish(books, settings, resolve_path):
    """Make this copy's part say exactly what may be seen now."""
    if not enabled():
        return
    with _lock:
        root, folder = own_folder(), own_folder() / "books"
        listed = [b for b in books if settings["on"] and b.get("sha256") and not any(private_by(b, settings))]
        there = {p.name for p in folder.glob("*")} if folder.is_dir() else set()
        entries = []
        for book in listed:
            name = f"{book['sha256']}.epub"
            if name not in there:
                folder.mkdir(parents=True, exist_ok=True)
                tmp = folder / f".{uuid.uuid4().hex}.tmp"
                try:
                    copy_file(resolve_path(book), tmp)
                    os.replace(tmp, folder / name)
                    there.add(name)
                except (OSError, ValueError):
                    continue  # gone or changed since the list was made
                finally:
                    tmp.unlink(missing_ok=True)
            entries.append({field: book.get(field) for field in _FIELDS})
        # The list first: nobody is sent to a file that is about to go.
        data = {"books": entries}
        if data != _read_list(MEMBER):
            if entries or (root / "list.json").exists():
                _write_json(root / "list.json", data)
        for name in there - {f"{e['sha256']}.epub" for e in entries}:
            (folder / name).unlink(missing_ok=True)


# ---- Everyone's ------------------------------------------------------------

def _read_list(member):
    try:
        data = json.loads((SHARED_DIR / member / "list.json").read_text(encoding="utf-8"))
        return data if isinstance(data, dict) and isinstance(data.get("books"), list) else {"books": []}
    except (OSError, ValueError):
        return {"books": []}


def _members():
    try:
        return sorted(p.name for p in SHARED_DIR.iterdir() if p.is_dir() and club._MEMBER.match(p.name))
    except OSError:
        return []


def _entries(member):
    """A part is written by another copy, so nothing in it is taken for granted."""
    for entry in _read_list(member)["books"]:
        if isinstance(entry, dict) and _SHA.match(str(entry.get("sha256"))) and isinstance(entry.get("title"), str):
            clean = {f: entry.get(f) if isinstance(entry.get(f), (str, int, float)) else None for f in _FIELDS}
            clean["added_at"] = clean["added_at"] if isinstance(clean["added_at"], (int, float)) else 0
            yield {**clean, "member": member}


def _name(book):
    title = " ".join(str(book.get("title") or "").split()).casefold()
    return (title, library.author_key(book.get("author"))) if title else None


def everything():
    """Each book once, the newest request first. The same book is the same by
    its key or by title and author, as when importing."""
    found, by = [], {}
    for entry in sorted((e for m in _members() for e in _entries(m)), key=lambda e: e["added_at"]):
        marks = [m for m in (entry["key"] and ("key", entry["key"]), _name(entry)) if m]
        book = next((by[m] for m in marks if m in by), None)
        if book is None:
            book = {**entry, "copies": []}
            found.append(book)
        for mark in marks:
            by.setdefault(mark, book)
        if entry["member"] not in [c["member"] for c in book["copies"]]:
            book["copies"].append(entry)
    return sorted(found, key=lambda b: -b["added_at"])


def file_of(sha):
    """The file of a listed book, or None. Never one outside the part it is in,
    whatever a link there says."""
    if not _SHA.match(sha):
        return None
    for member in _members():
        if any(e["sha256"] == sha for e in _entries(member)):
            path = SHARED_DIR / member / "books" / f"{sha}.epub"
            root = SHARED_DIR.resolve() / member / "books"
            if path.is_file() and path.resolve() == root / path.name:
                return path
    return None


def add(sha, destination_for):
    """Put a shared book on the shelves, whole or not at all."""
    src = file_of(sha)
    if src is None:
        raise FileNotFoundError(sha)
    dest = destination_for(src)
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(f".{uuid.uuid4().hex}.part")
    try:
        copy_file(src, tmp)
        with tmp.open("rb") as f:
            if hashlib.file_digest(f, "sha256").hexdigest() != sha:
                raise ValueError("This book's file is damaged")
        if library.read_club_id(tmp):
            library.remove_club_id(tmp)  # adding a book is not joining its club
        os.replace(tmp, dest)
    finally:
        tmp.unlink(missing_ok=True)
    return dest
