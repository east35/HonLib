import json
import os
import shutil
import threading
from datetime import datetime, timezone
from pathlib import Path

_config_dir = os.environ.get("EBOOK_LIB_CONFIG_DIR")
CONFIG_DIR = Path(_config_dir) if _config_dir else Path.home() / ".ebook-library-config"
PROGRESS_PATH = CONFIG_DIR / "progress.json"
DAILY_BACKUPS = 14
_lock = threading.RLock()


class ProgressUnavailable(Exception):
    """The saved places exist but can't be read or written just now."""


def _now_iso():
    # Progress can be written several times in one second while paging. Keep
    # microseconds so every accepted position gets a distinct conflict token.
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


def _is_older(candidate, current):
    """Compare ISO timestamps safely across legacy second/microsecond formats."""
    try:
        parse = lambda value: datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return parse(candidate) < parse(current)
    except (TypeError, ValueError):
        return str(candidate) < str(current)


# ---- The file and its backups ----------------------------------------------
# progress.json is the only record of every place and bookmark, so it is never
# written over unless its contents were read first. Beside it are kept:
#   progress-previous.json        the version before the last write
#   progress-backups/<day>.json   the first version of each day
#   progress-damaged-<time>.json  a file that couldn't be read, kept as it was
#   progress-recovered.json       what the app should tell the reader about it

def _previous_path():
    return PROGRESS_PATH.with_name("progress-previous.json")


def _backup_dir():
    return PROGRESS_PATH.with_name("progress-backups")


def _notice_path():
    return PROGRESS_PATH.with_name("progress-recovered.json")


def _parse(path):
    """The places in a file. ValueError when it isn't a usable progress file."""
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not isinstance(data.get("books"), dict):
        raise ValueError("not a progress file")
    bookmarks = data.get("bookmarks")
    return {"books": data["books"], "bookmarks": bookmarks if isinstance(bookmarks, dict) else {}}


def _write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    with tmp.open("w", encoding="utf-8") as f:
        f.write(json.dumps(data, indent=2, ensure_ascii=False))
        # On disk before it takes the old file's name: otherwise a power cut
        # can leave the new name on an empty file.
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def _last_good():
    """(data, when it was written) from the newest readable backup."""
    try:
        paths = [_previous_path(), *sorted(_backup_dir().glob("*.json"), reverse=True)]
    except OSError:
        paths = [_previous_path()]
    for path in paths:
        try:
            data = _parse(path)
            written = datetime.fromtimestamp(path.stat().st_mtime, timezone.utc)
        except (OSError, ValueError):
            continue
        return data, written.isoformat(timespec="seconds").replace("+00:00", "Z")
    return None, None


def _recover():
    """Set a damaged file aside and go back to the last good one."""
    now = _now_iso()
    aside = PROGRESS_PATH.with_name(f"progress-damaged-{now.replace(':', '')}.json")
    data, written = _last_good()
    try:
        shutil.copy2(PROGRESS_PATH, aside)
        _write(_notice_path(), {"at": now, "restored_from": written, "kept_as": aside.name})
        data = data or {"books": {}, "bookmarks": {}}
        _write(PROGRESS_PATH, data)
    except OSError as e:
        raise ProgressUnavailable("Reading places are damaged and couldn't be restored") from e
    return data


def load_progress():
    with _lock:
        try:
            return _parse(PROGRESS_PATH)
        except FileNotFoundError:
            return {"books": {}, "bookmarks": {}}
        except OSError as e:
            # The file may be fine and only out of reach. Say so rather than
            # carry on as if there were no places.
            raise ProgressUnavailable("Reading places couldn't be read") from e
        except (ValueError, RecursionError):
            return _recover()


def recovery_notice():
    """What to tell the reader about the last recovery, or None."""
    try:
        data = json.loads(_notice_path().read_text(encoding="utf-8"))
        return {"at": str(data["at"]), "restored_from": data.get("restored_from")}
    except (OSError, ValueError, KeyError, TypeError):
        return None


def save_progress(data):
    """Write the places. Callers hold the lock and loaded `data` first."""
    with _lock:
        try:
            if PROGRESS_PATH.exists():
                _keep_backups()
            _write(PROGRESS_PATH, data)
        except OSError as e:
            raise ProgressUnavailable("Reading places couldn't be saved") from e


def _keep_backups():
    previous = _previous_path()
    tmp = previous.with_name(previous.name + ".tmp")
    shutil.copy2(PROGRESS_PATH, tmp)
    os.replace(tmp, previous)
    folder = _backup_dir()
    today = folder / f"{datetime.now(timezone.utc):%Y-%m-%d}.json"
    if today.exists():
        return
    folder.mkdir(parents=True, exist_ok=True)
    tmp = today.with_name(today.name + ".tmp")
    shutil.copy2(PROGRESS_PATH, tmp)
    os.replace(tmp, today)
    for old in sorted(folder.glob("*.json"))[:-DAILY_BACKUPS]:
        old.unlink(missing_ok=True)


def get_book_progress(book_id):
    data = load_progress()
    return data["books"].get(book_id) or {}


def update_book_progress(book_id, *, cfi=None, percent=None, base=None, first=False):
    with _lock:
        data = load_progress()
        current = data["books"].get(book_id)
        # Staleness guard: `base` is the `last_opened` token the caller loaded its
        # position from. If we already hold a newer one, another device advanced
        # after this session synced — reject the write so a stale tab can't clobber
        # newer progress. Equal timestamps (same-second concurrent) are allowed.
        if base and current and current.get("last_opened") and _is_older(base, current["last_opened"]):
            return {"stale": True, "entry": current}
        # `first` says the caller believes the book has no place yet. If it has
        # one, the caller never saw it and must not replace it.
        if first and not base and current:
            return {"stale": True, "entry": current}
        entry = data["books"].setdefault(book_id, {})
        if cfi is not None:
            entry["cfi"] = str(cfi)
        if percent is not None:
            try:
                entry["percent"] = max(0.0, min(1.0, float(percent)))
            except (TypeError, ValueError):
                entry["percent"] = 0.0
        entry["last_opened"] = _now_iso()
        save_progress(data)
        return {"stale": False, "entry": entry}


def reset_book_progress(book_id):
    with _lock:
        data = load_progress()
        existed = book_id in data["books"]
        if existed:
            del data["books"][book_id]
            save_progress(data)
        return existed


def delete_book_data(book_id):
    """Remove all persisted reader state for a book that left the library."""
    with _lock:
        data = load_progress()
        removed_progress = data["books"].pop(book_id, None) is not None
        removed_bookmarks = data.setdefault("bookmarks", {}).pop(book_id, None) is not None
        if removed_progress or removed_bookmarks:
            save_progress(data)
        return removed_progress or removed_bookmarks


def update_bookmark(book_id, *, cfi, add, percent=None, label=None):
    """Atomically add or remove a CFI bookmark and return the book's list."""
    cfi = str(cfi or "").strip()
    if not cfi:
        raise ValueError("cfi required")
    with _lock:
        data = load_progress()
        by_book = data.setdefault("bookmarks", {})
        items = by_book.setdefault(book_id, [])
        if not isinstance(items, list):
            items = by_book[book_id] = []

        # A CFI identifies one exact reading position, so repeated requests are
        # idempotent and cannot create duplicate bookmarks.
        items[:] = [item for item in items if not isinstance(item, dict) or item.get("cfi") != cfi]
        if add:
            try:
                fraction = max(0.0, min(1.0, float(percent)))
            except (TypeError, ValueError):
                fraction = 0.0
            items.append({
                "cfi": cfi,
                "percent": fraction,
                "label": str(label or "Bookmark").strip()[:200] or "Bookmark",
                "created_at": _now_iso(),
            })
        if not items:
            by_book.pop(book_id, None)
        save_progress(data)
        return list(by_book.get(book_id, []))
