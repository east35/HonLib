"""Where a book's file lives, and moving it without losing anything.

A book's id is a hash of its path, so progress and bookmarks have to move with
the file. Journal passages don't: they refer to the book's key, which comes from
inside the EPUB and which an edit never changes.
"""

import os
import re
import threading
from pathlib import Path

import crosspoint_sync
import library
import progress

_lock = threading.RLock()


def safe_name(value, fallback):
    value = re.sub(r'[\\/:*?"<>|]+', " ", str(value or "").strip())
    value = re.sub(r"\s+", " ", value).strip(" .")
    return value or fallback


# Folder identity used when filing a book. Case and a leading (or trailing
# ", ") "The" are ignored, matching how the library sorts and how the staging
# form's series autocomplete dedupes its suggestions.
def folder_key(name):
    value = re.sub(r"\s+", " ", str(name or "").strip())
    value = re.sub(r"^the\s+", "", value, flags=re.IGNORECASE)
    value = re.sub(r",\s*the$", "", value, flags=re.IGNORECASE)
    return value.casefold()


def library_dir_for(root, name, key=folder_key):
    """Reuse the folder this series/author is already filed under, if any.

    Without this, "Dark Tower" and "The Dark Tower" become separate directories
    and the series splits into two shelves. An exact match wins; otherwise the
    first in sorted order, so a library that already holds a split keeps
    picking the same side of it. Existing folders are never renamed here.
    """
    root = Path(root)
    wanted = key(name)
    if not wanted or (root / name).is_dir():
        return root / name
    try:
        entries = sorted(root.iterdir())
    except OSError:
        return root / name
    for entry in entries:
        if entry.is_dir() and not entry.name.startswith((".", "@")) and key(entry.name) == wanted:
            return entry
    return root / name


def format_series_index(value):
    value = str(value or "").strip()
    try:
        number = float(value)
        if number.is_integer():
            return f"{int(number):02d}"
    except (ValueError, OverflowError):
        pass
    return value.zfill(2) if value.isdigit() else value


def destination_for(root, meta, current=None, exact=False):
    """The path a book belongs at. `current` is where it is now, which doesn't
    count as taken. `exact` uses the proper folder name even when a differently
    spelled folder exists (the library cleanup)."""
    root = Path(root).resolve()
    title = safe_name(meta.get("title"), "Untitled")
    if meta.get("series"):
        name, key = safe_name(meta["series"], "Series"), folder_key
        index = safe_name(format_series_index(meta.get("series_index")), "")
        filename = f"{index} - {title}.epub" if index else f"{title}.epub"
    else:
        name, key = safe_name(meta.get("author"), "Unknown Author"), library.author_key
        filename = f"{title}.epub"
    folder = root / name if exact else library_dir_for(root, name, key)
    wanted = folder / filename
    for n in range(1, 1000):
        candidate = wanted if n == 1 else wanted.with_name(f"{wanted.stem} ({n}){wanted.suffix}")
        if candidate == current or not candidate.exists():
            return candidate
    raise FileExistsError(wanted)


def _sidecars(path):
    return [path.with_suffix(ext) for ext in (".opf", ".jpg") if path.with_suffix(ext).is_file()]


def update_book(root, relpath, changes=None, exact=False):
    """Edit a book's metadata and file it where it then belongs. Returns its new
    relative path. If any step fails, everything is put back."""
    root = Path(root).resolve()
    with _lock:
        path = library.resolve_book_path(root, relpath)
        relpath = path.relative_to(root).as_posix()
        before = library.read_book_metadata(path)
        if before["club_id"] and changes:
            raise ValueError("Book club copies have to stay identical")
        key = library.book_key_for(before)
        old_id = library.book_id_for_relpath(relpath)
        documents = [crosspoint_sync.filename_document_id(path.name), crosspoint_sync.binary_document_id(path)]
        original = path.read_bytes() if changes else None
        saved = progress.snapshot()
        renamed = []
        dest = path
        try:
            meta = library.write_book_metadata(path, **changes) if changes else before
            if library.book_key_for(meta) != key:
                raise RuntimeError("The edit would have disconnected this book's journal passages")
            dest = destination_for(root, meta, current=path, exact=exact)
            if root not in dest.resolve().parents:
                raise ValueError("path escapes library root")
            new_relpath = dest.relative_to(root).as_posix()
            if dest != path:
                dest.parent.mkdir(parents=True, exist_ok=True)
                for src in [*_sidecars(path), path]:
                    target = dest.with_suffix(src.suffix)
                    if src != path and target.exists():
                        continue   # never overwrite another book's leftovers
                    os.rename(src, target)
                    renamed.append((src, target))
            if changes or dest != path:
                progress.move_book(old_id, library.book_id_for_relpath(new_relpath), documents)
        except Exception:
            for src, target in reversed(renamed):
                os.rename(target, src)
            if original is not None:
                tmp = path.with_name(f".{path.name}.restore")
                tmp.write_bytes(original)
                os.replace(tmp, path)
            progress.restore(saved, old_id)
            raise
        if dest.parent != path.parent and path.parent != root:
            try:
                path.parent.rmdir()   # only succeeds when nothing is left in it
            except OSError:
                pass
        return new_relpath
