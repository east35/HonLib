import json
import os
import shutil
import threading
from datetime import datetime, timedelta, timezone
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
    places = {"books": data["books"], "bookmarks": bookmarks if isinstance(bookmarks, dict) else {}}
    # `keys` and `moved` are explained at follow_books.
    for extra in ("keys", "moved"):
        if isinstance(data.get(extra), dict) and data[extra]:
            places[extra] = data[extra]
    return places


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


# ---- Books that move -------------------------------------------------------
# Places are saved under a book's id, which is made from its file path, because
# that is what every device sends. So that they still belong to the book rather
# than to the path:
#   keys   id -> the book's own key (library.book_key_for), for each id that has
#          a place or bookmarks
#   moved  old id -> new id, so that a device that still has the book open under
#          its old id writes to the right place

def _current_id(data, book_id):
    if book_id in data["books"] or book_id in data["bookmarks"]:
        return book_id
    return data.get("moved", {}).get(book_id, book_id)


def _newer(a, b):
    if not a or not b:
        return a or b
    return b if _is_older(a.get("last_opened") or "", b.get("last_opened") or "") else a


def follow_books(books):
    """Bring places along for books whose file was moved or renamed.

    `books` is a scan of the whole library. A place whose book isn't in it is
    kept: the file may be back tomorrow. It moves only to the one book in the
    library with the same key. Returns whether anything moved.
    """
    present = {b["id"]: b["key"] for b in books if b.get("key")}
    by_key = {}
    for book_id, key in present.items():
        by_key.setdefault(key, []).append(book_id)
    with _lock:
        data = load_progress()
        keys, moved = dict(data.get("keys", {})), dict(data.get("moved", {}))
        before = (dict(keys), dict(moved))
        carried = False
        for book_id in set(data["books"]) | set(data["bookmarks"]):
            if book_id in present:
                keys[book_id] = present[book_id]
                continue
            homes = by_key.get(keys.get(book_id)) or []
            if len(homes) != 1:
                continue
            new_id = homes[0]
            place = _newer(data["books"].pop(book_id, None), data["books"].get(new_id))
            if place:
                data["books"][new_id] = place
            marks = data["bookmarks"].pop(book_id, None) or []
            if marks:
                have = data["bookmarks"].get(new_id) or []
                known = {m.get("cfi") for m in have if isinstance(m, dict)}
                data["bookmarks"][new_id] = have + [m for m in marks if not isinstance(m, dict) or m.get("cfi") not in known]
            keys[new_id] = keys.pop(book_id)
            moved[book_id] = new_id
            carried = True
        moved = {old: moved.get(new, new) for old, new in moved.items() if old not in present}
        tracked = set(data["books"]) | set(data["bookmarks"])
        keys = {book_id: key for book_id, key in keys.items() if book_id in tracked}
        if carried or (keys, moved) != before:
            data["keys"], data["moved"] = keys, moved
            save_progress(data)
        return carried


def get_book_progress(book_id):
    data = load_progress()
    return data["books"].get(_current_id(data, book_id)) or {}


def _fraction(percent):
    try:
        return max(0.0, min(1.0, float(percent)))
    except (TypeError, ValueError):
        return 0.0


def _read_time(age):
    """When a place that waited on a device was read, from how many seconds ago
    that was. The device counts them, so a wrong clock on it doesn't matter.
    None when it can't tell."""
    try:
        age = float(age)
        if age >= 0:
            return (datetime.now(timezone.utc) - timedelta(seconds=age)).isoformat(
                timespec="microseconds").replace("+00:00", "Z")
    except (TypeError, ValueError, OverflowError):
        pass
    return None


def _keep_replaced(entry, place, by, at):
    """Keep `place` for the reader to go back to, if `entry` is further back."""
    was_at = place.get("percent") or 0
    if (entry.get("percent") or 0) < was_at and was_at > (entry.get("replaced") or {}).get("percent", 0):
        entry["replaced"] = {"cfi": place.get("cfi"), "percent": was_at, "by": by, "at": at}
        return True
    return False


def update_book_progress(book_id, *, cfi=None, percent=None, base=None, first=False, jumped_by=None, age=None):
    """Save a place. `jumped_by` names a device that sends places without
    knowing the current one: if it moves the book backwards, the place it
    replaces is kept as `replaced`, for the reader to go back to.

    `age` marks a place that waited on a device until it could be sent: how many
    seconds ago it was read. When another device saved a place meanwhile, this one
    only wins if it was read later and is at least as far on: picking up a device
    that was left behind must not pull the book back. A place that loses though
    it was further on is kept as `replaced`."""
    with _lock:
        data = load_progress()
        book_id = _current_id(data, book_id)
        current = data["books"].get(book_id)
        read_at = _read_time(age) if age is not None else None
        # Staleness guard: `base` is the `last_opened` token the caller loaded its
        # position from. If we already hold a newer one, another device advanced
        # after this session synced — reject the write so a stale tab can't clobber
        # newer progress. Equal timestamps (same-second concurrent) are allowed.
        stale = bool(base and current and current.get("last_opened") and _is_older(base, current["last_opened"]))
        # `first` says the caller believes the book has no place yet. If it has
        # one, the caller never saw it and must not replace it. A book that was
        # only taken up (see take_up) has none.
        stale = stale or bool(first and not base and current and (current.get("cfi") or current.get("percent")))
        if stale and cfi is not None and current.get("cfi") == str(cfi):
            # The place is here already: the save arrived before, and only its
            # answer was lost.
            return {"stale": False, "entry": current}
        waited = stale and age is not None
        wins = (waited and read_at and _is_older(current.get("read_at") or current.get("last_opened") or "", read_at)
                and _fraction(percent) >= (current.get("percent") or 0))
        if stale and not wins:
            if waited and _keep_replaced(current, {"cfi": cfi, "percent": _fraction(percent)}, "other device", _now_iso()):
                save_progress(data)
            return {"stale": True, "entry": current}
        entry = data["books"].setdefault(book_id, {})
        earlier = dict(entry)
        if cfi is not None:
            entry["cfi"] = str(cfi)
        if percent is not None:
            entry["percent"] = _fraction(percent)
        entry["last_opened"] = _now_iso()
        # `last_opened` is when a place arrived, and what devices compare. When it
        # was read earlier than that, the next one that waited needs to know.
        entry.pop("read_at", None)
        if read_at:
            entry["read_at"] = read_at
        # Reading a book again takes it up again. A place that was read before
        # it was put aside, and only arrives now, doesn't.
        if entry.get("not_reading") and not (read_at and _is_older(read_at, entry["not_reading"])):
            del entry["not_reading"]
        now_at = entry.get("percent") or 0
        if jumped_by or waited:
            _keep_replaced(entry, earlier, jumped_by or "offline reading", entry["last_opened"])
        # Read past it again: nothing left to go back to.
        if entry.get("replaced") and now_at >= entry["replaced"].get("percent", 0):
            del entry["replaced"]
        save_progress(data)
        return {"stale": False, "entry": entry}


def forget_replaced(book_id):
    """The reader has answered the offer to go back."""
    with _lock:
        data = load_progress()
        entry = data["books"].get(_current_id(data, book_id)) or {}
        if entry.pop("replaced", None) is not None:
            save_progress(data)


def set_not_reading(book_id, not_reading):
    """Put a started book aside, or take it up again. Its place stays as it is,
    and so does `last_opened`, which devices compare places by. Returns the
    entry, or None when the book has no place."""
    with _lock:
        data = load_progress()
        entry = data["books"].get(_current_id(data, book_id))
        if entry is None:
            return None
        if bool(entry.get("not_reading")) != not_reading:
            if not_reading:
                entry["not_reading"] = _now_iso()
            else:
                del entry["not_reading"]
            save_progress(data)
        return entry


def take_up(book_id):
    """Count a book as being read before its first page is: `reading` puts it
    in In Progress at 0%. A place it already has stays as it is."""
    with _lock:
        data = load_progress()
        entry = data["books"].setdefault(_current_id(data, book_id), {"percent": 0.0, "last_opened": _now_iso()})
        entry["reading"] = True
        entry.pop("not_reading", None)
        save_progress(data)
        return entry


def reset_book_progress(book_id):
    with _lock:
        data = load_progress()
        book_id = _current_id(data, book_id)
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
        book_id = _current_id(data, book_id)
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
