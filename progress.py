import json
import os
import threading
from datetime import datetime, timezone
from pathlib import Path

_config_dir = os.environ.get("EBOOK_LIB_CONFIG_DIR")
CONFIG_DIR = Path(_config_dir) if _config_dir else Path.home() / ".ebook-library-config"
PROGRESS_PATH = CONFIG_DIR / "progress.json"
# Books that have moved: old id -> new id, and the ids a reader's sync knows the
# old file by -> new id. Lets a device that hasn't caught up keep its place.
MOVES_PATH = CONFIG_DIR / "moves.json"
_lock = threading.Lock()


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


def load_progress():
    if PROGRESS_PATH.exists():
        try:
            data = json.loads(PROGRESS_PATH.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                books = data.get("books")
                if isinstance(books, dict):
                    bookmarks = data.get("bookmarks")
                    return {
                        "books": books,
                        "bookmarks": bookmarks if isinstance(bookmarks, dict) else {},
                    }
        except Exception:
            pass
    return {"books": {}, "bookmarks": {}}


def save_progress(data):
    PROGRESS_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = PROGRESS_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, PROGRESS_PATH)


def get_book_progress(book_id):
    data = load_progress()
    return data["books"].get(book_id) or {}


def update_book_progress(book_id, *, cfi=None, percent=None, base=None):
    with _lock:
        data = load_progress()
        current = data["books"].get(book_id)
        # Staleness guard: `base` is the `last_opened` token the caller loaded its
        # position from. If we already hold a newer one, another device advanced
        # after this session synced — reject the write so a stale tab can't clobber
        # newer progress. Equal timestamps (same-second concurrent) are allowed.
        if base and current and current.get("last_opened") and _is_older(base, current["last_opened"]):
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


# ---- Moved books -----------------------------------------------------------

def _load_moves():
    try:
        data = json.loads(MOVES_PATH.read_text(encoding="utf-8"))
        return {"books": dict(data["books"]), "documents": dict(data["documents"])}
    except (OSError, ValueError, KeyError, TypeError):
        return {"books": {}, "documents": {}}


def _save_moves(moves):
    MOVES_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = MOVES_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(moves, indent=2), encoding="utf-8")
    os.replace(tmp, MOVES_PATH)


def moved_book(book_id):
    return _load_moves()["books"].get(book_id, book_id)


def moved_document(document_id):
    return _load_moves()["documents"].get(document_id)


def move_book(old_id, new_id, documents=()):
    """Carry a book's position and bookmarks to its new id."""
    with _lock:
        moves = _load_moves()
        if old_id != new_id:
            for known in moves.values():
                for name, target in known.items():
                    if target == old_id:
                        known[name] = new_id
            moves["books"][old_id] = new_id
            moves["books"].pop(new_id, None)
        for document in documents:
            moves["documents"][document] = new_id
        _save_moves(moves)
        if old_id == new_id:
            return
        data = load_progress()
        changed = False
        for section in ("books", "bookmarks"):
            if old_id in data[section]:
                data[section][new_id] = data[section].pop(old_id)
                changed = True
        if changed:
            save_progress(data)


def snapshot():
    """What restore() needs to undo a move_book()."""
    with _lock:
        return {"progress": load_progress(), "moves": _load_moves()}


def restore(saved, old_id):
    """Undo a failed move of one book, leaving every other book's newer
    progress alone."""
    with _lock:
        moved_to = _load_moves()["books"].get(old_id)
        if moved_to and saved["moves"]["books"].get(old_id) != moved_to:
            data = load_progress()
            for section in ("books", "bookmarks"):
                if old_id not in data[section] and old_id in saved["progress"][section] and moved_to in data[section]:
                    data[section][old_id] = data[section].pop(moved_to)
                    if moved_to in saved["progress"][section]:
                        data[section][moved_to] = saved["progress"][section][moved_to]
            save_progress(data)
        if _load_moves() != saved["moves"]:
            _save_moves(saved["moves"])
