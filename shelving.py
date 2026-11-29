"""Which folder and file name a book is imported under."""

import re
from pathlib import Path

import library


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
    picking the same side of it. Existing folders are never renamed.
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


def destination_for(root, meta):
    """A free path for a newly imported book."""
    root = Path(root).resolve()
    title = safe_name(meta.get("title"), "Untitled")
    if meta.get("series"):
        name, key = safe_name(meta["series"], "Series"), folder_key
        index = safe_name(format_series_index(meta.get("series_index")), "")
        filename = f"{index} - {title}.epub" if index else f"{title}.epub"
    else:
        name, key = safe_name(meta.get("author"), "Unknown Author"), library.author_key
        filename = f"{title}.epub"
    folder = library_dir_for(root, name, key)
    wanted = folder / filename
    for n in range(1, 1000):
        candidate = wanted if n == 1 else wanted.with_name(f"{wanted.stem} ({n}){wanted.suffix}")
        if not candidate.exists():
            return candidate
    raise FileExistsError(wanted)
