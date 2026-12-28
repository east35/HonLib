"""Book club: HonLib instances on one box reading the same books together.

Each instance runs in its own container with its own library. They meet in one
shared folder (EBOOK_LIB_CLUB_DIR), which lives on the server only and is never
synced to a reader:

    books/<club_id>.epub     every club book, for the others to join with
    progress/<member>.json   one member's position in the club books they joined
    journals/<member>.json   that member's passages from club-tagged books
    invites/<member>.json    whom that member invited to which club book

Every write is an atomic replace, so the containers never need to lock anything.

A club is a series made of club-tagged books, or one club book with no series.
A book is club-tagged when its OPF carries <meta name="honlib:club">. Marking a
book tags it and offers it to the members who were picked, and to nobody else.
Joining tags the copy they have, when it is the same text, or gives them this
one. Nobody joins without choosing to.
"""

import json
import os
import re
import shutil
import uuid
from datetime import datetime, timezone
from pathlib import Path

import library

_MEMBER = re.compile(r"^[a-z0-9][a-z0-9-]{0,31}$")
FINISHED = 0.995

CLUB_DIR = Path(os.environ["EBOOK_LIB_CLUB_DIR"]) if os.environ.get("EBOOK_LIB_CLUB_DIR") else None
MEMBER = (os.environ.get("EBOOK_LIB_MEMBER") or "").strip().lower()


def enabled():
    return CLUB_DIR is not None and bool(_MEMBER.match(MEMBER))


def display_name(member):
    return member.replace("-", " ").title()


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _read_json(path):
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def shared_folders():
    """The folders this member writes to."""
    return [CLUB_DIR, CLUB_DIR / "progress", CLUB_DIR / "journals", CLUB_DIR / "books", CLUB_DIR / "invites"]


def _shared_folder(path):
    """Make a folder that every member can write to. The members' containers
    may run as different users, and each has to be able to clear a book away,
    whoever put it there."""
    missing = []
    while path != CLUB_DIR.parent:
        missing.append(path)
        path = path.parent
    for folder in reversed(missing):
        folder.mkdir(parents=True, exist_ok=True)
        info = folder.stat()
        if info.st_uid == os.geteuid() and info.st_mode & 0o777 != 0o777:
            folder.chmod(0o777)


def _write_json(path, data):
    path = Path(path)
    _shared_folder(path.parent)
    tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex[:8]}.tmp")
    tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, path)


def new_club_id():
    return uuid.uuid4().hex


def club_key(book):
    """Which club a club-tagged book belongs to: its series, else itself."""
    series = " ".join(str(book.get("series") or "").split()).casefold()
    return f"s:{series}" if series else f"b:{book['club_id']}"


def members():
    """Everyone who has joined: each instance writes its progress file at start."""
    if not enabled():
        return []
    found = {MEMBER}
    try:
        for path in (CLUB_DIR / "progress").glob("*.json"):
            if _MEMBER.match(path.stem):
                found.add(path.stem)
    except OSError:
        pass
    return sorted(found)


def partners():
    return [m for m in members() if m != MEMBER]


# ---- Invitations -----------------------------------------------------------
# Whoever invited someone to a club book chooses who else is: a reader who was
# only invited can't let others see the inviter's place and highlights. When
# nobody reading it has invited anyone (they left, or the club is from before
# invitations), any of its readers can start to.

def _invitations(member):
    """{club_id: [members]}. An empty list: was in that club, invites nobody."""
    data = _read_json(CLUB_DIR / "invites" / f"{member}.json") or {}
    return {club_id: [m for m in invited if isinstance(m, str)]
            for club_id, invited in data.items() if isinstance(invited, list)}


def _inviters(club_id):
    """Those reading a club book who invited someone to it, with whom."""
    found = {}
    for member in members():
        invited = _invitations(member).get(club_id)
        if invited and club_id in _member_progress(member):
            found[member] = invited
    return found


def may_invite(club_id):
    inviters = _inviters(club_id)
    return not inviters or MEMBER in inviters


def is_invited(club_id):
    """Whether this member may join."""
    inviters = _inviters(club_id)
    if inviters:
        return any(MEMBER in invited for invited in inviters.values())
    return club_id in _invitations(MEMBER)  # was in it before, so may come back


def participants(club_id):
    """Everyone who reads a club book or is invited to."""
    readers = {m for m in members() if club_id in _member_progress(m)}
    return readers.union(*_inviters(club_id).values())


def invite(club_id, picked):
    """Make `picked` the members this one invites. Those who already joined on
    an invitation stay: they can leave, but not be sent away."""
    invitations = _invitations(MEMBER)
    joined = [m for m in invitations.get(club_id, []) if club_id in _member_progress(m)]
    invitations[club_id] = sorted({*joined, *picked})
    _write_json(CLUB_DIR / "invites" / f"{MEMBER}.json", invitations)


def withdraw_invitations(club_id):
    """On leaving: invite nobody any more, but remember having been there."""
    _write_json(CLUB_DIR / "invites" / f"{MEMBER}.json", {**_invitations(MEMBER), club_id: []})


# ---- Shared journals ------------------------------------------------------

def publish_journal(books, passages):
    """Publish a snapshot so edits and deletions replace the prior view."""
    by_id = {b["id"]: b for b in books}
    by_key = {}
    for book in books:
        by_key.setdefault(book["key"], []).append(book)
    shared = {}
    for passage in passages:
        source = passage.get("source") or {}
        candidates = by_key.get(source.get("book_key"), []) if isinstance(source.get("book_key"), str) else []
        book_id = source.get("book_id")
        book = by_id.get(book_id) if isinstance(book_id, str) else None
        if book is None and len(candidates) == 1:
            book = candidates[0]
        if not book or not book.get("club_id") or book not in candidates:
            continue
        if source.get("club_id") and source["club_id"] != book["club_id"]:
            continue
        entry = {key: passage[key] for key in ("id", "created", "updated", "text", "note", "tags", "style")
                 if key in passage}
        entry["source"] = {key: source[key] for key in ("chapter", "cfi", "percent") if key in source}
        shared.setdefault(book["club_id"], []).append(entry)
    path = CLUB_DIR / "journals" / f"{MEMBER}.json"
    if shared != _read_json(path):
        _write_json(path, shared)
    return shared


def journal_state(books, own):
    """Read club entries using the club ID, even when copies have different paths."""
    local = {b["club_id"]: b for b in books if b.get("club_id")}
    journals = []
    for club_id, book in local.items():
        journals.append({
            "id": f"club-{club_id}",
            "club_id": club_id,
            "name": f"{book['title']} · Club Journal",
            "sources": [{"type": "book", "book_key": book["key"], "enabled": True}],
        })
    member_entries = []
    for member in partners():
        data = _read_json(CLUB_DIR / "journals" / f"{member}.json") or {}
        for club_id, book in local.items():
            for original in data.get(club_id, []):
                entry_id = uuid.uuid5(uuid.NAMESPACE_URL, f"honlib:{club_id}:{member}:{original['id']}")
                member_entries.append({
                    **original,
                    "id": f"club-entry-{entry_id}",
                    "club_author": display_name(member),
                    "journals": [f"club-{club_id}"],
                    "source": {
                        **original["source"], "club_id": club_id, "book_key": book["key"], "book_id": book["id"],
                        "title": book["title"], "author": book.get("author"), "series": book.get("series"),
                        "series_index": book.get("series_index"),
                    },
                })
    return {
        "me": display_name(MEMBER),
        "journals": journals,
        "passages": member_entries,
        "own": {entry["id"]: club_id for club_id, entries in own.items() for entry in entries},
    }


# ---- Club books ------------------------------------------------------------

def _books_folder():
    return CLUB_DIR / "books"


def _put(src, dest):
    _shared_folder(dest.parent)
    tmp = dest.with_name(f".{dest.name}.{uuid.uuid4().hex[:8]}.tmp")
    try:
        shutil.copyfile(src, tmp)
        os.replace(tmp, dest)
    finally:
        tmp.unlink(missing_ok=True)


def _take_deliveries():
    """A copy from before books were offered puts them in an inbox."""
    for path in (CLUB_DIR / "inbox" / MEMBER).glob("*.epub"):
        club_id = library.read_club_id(path)
        if club_id and not (_books_folder() / f"{club_id}.epub").exists():
            _put(path, _books_folder() / f"{club_id}.epub")
        path.unlink(missing_ok=True)


def _keep_books(entries, path_of):
    """See to it that each club book is there for others to join with, also
    those who come later, and that a book nobody has any more is not."""
    folder = _books_folder()
    for club_id in entries:
        if not (folder / f"{club_id}.epub").exists():
            _put(path_of[club_id], folder / f"{club_id}.epub")
    in_use = set().union(*(_member_progress(m) for m in members()))
    for path in folder.glob("*.epub"):
        if path.stem not in in_use:
            path.unlink(missing_ok=True)


def book_file(club_id):
    """The file to join a club with, or None."""
    if not enabled() or not library._CLUB_ID.match(str(club_id)):
        return None
    path = _books_folder() / f"{club_id}.epub"
    return path if path.is_file() and not path.is_symlink() else None


def offers(books):
    """The club books this member is invited to and hasn't joined."""
    joined = {b["club_id"] for b in books if b.get("club_id")}
    found = {}
    for member in partners():
        for club_id, entry in _member_progress(member).items():
            if club_id not in joined and book_file(club_id) and is_invited(club_id):
                offer = found.setdefault(club_id, {
                    "club_id": club_id, "title": entry.get("title"), "author": entry.get("author"),
                    "series": entry.get("series"), "series_index": entry.get("series_index"),
                    "has_cover": bool(entry.get("has_cover")), "readers": []})
                offer["readers"].append(display_name(member))
    return sorted(found.values(), key=lambda o: (str(o["series"] or o["title"]).casefold(), _order(o["series_index"])))


# ---- Progress --------------------------------------------------------------

def _entry_for(book, path, saved):
    chapters = library.book_chapters(path)["chapters"]
    percent = float(saved.get("percent") or 0)
    index = library.position_chapter(path, saved.get("cfi"), percent) if saved else None
    return {
        "title": book.get("title"),
        "author": library.author_name(book.get("author")),
        "series": book.get("series"),
        "series_index": book.get("series_index"),
        "has_cover": bool(book.get("has_cover")),
        "percent": percent,
        "not_reading": bool(saved.get("not_reading")),
        "cfi": saved.get("cfi"),
        "chapter": index,
        "chapter_label": chapters[index]["label"] if index is not None and index < len(chapters) else None,
        "chapter_count": len(chapters),
        "updated": saved.get("last_opened"),
    }


def publish_progress(books, saved_progress, resolve_path):
    """Rewrite this member's progress file from the library and progress.json."""
    if not enabled():
        return None
    _take_deliveries()
    entries, path_of = {}, {}
    for book in books:
        if not book.get("club_id"):
            continue
        try:
            path = resolve_path(book)
        except (OSError, ValueError):
            continue
        path_of[book["club_id"]] = path
        entries[book["club_id"]] = _entry_for(book, path, saved_progress.get(book["id"]) or {})
    data = {"member": MEMBER, "updated": _now(), "books": entries}
    _write_json(CLUB_DIR / "progress" / f"{MEMBER}.json", data)
    _keep_books(entries, path_of)
    return data


def _member_progress(member):
    data = _read_json(CLUB_DIR / "progress" / f"{member}.json") or {}
    books = data.get("books")
    return books if isinstance(books, dict) else {}


def reader_positions(club_id):
    """Partners with an exact saved EPUB position in this club book."""
    positions = []
    for member in partners():
        entry = _member_progress(member).get(club_id) or {}
        cfi = entry.get("cfi")
        if isinstance(cfi, str) and cfi.startswith("epubcfi("):
            positions.append({"name": display_name(member), "cfi": cfi})
    return positions


# ---- What the app shows ----------------------------------------------------

def _order(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return float("inf")


def state():
    """Every club this member is in or invited to, and where each member is.

    `position` counts chapters from the start of the series (the chapters of
    every earlier book, plus the chapter reached in this one), so two members
    can be compared across books. Both hold identical files, so front matter
    counts the same for both. None means not started.
    """
    if not enabled():
        return {"enabled": False}
    everyone = members()
    progress_by = {m: _member_progress(m) for m in everyone}
    # Book details come from whoever has a copy; the files are identical.
    books = {}
    for member in everyone:
        for club_id, entry in progress_by[member].items():
            books.setdefault(club_id, entry)
    books = {club_id: entry for club_id, entry in books.items()
             if club_id in progress_by[MEMBER] or is_invited(club_id)}
    clubs = {}
    for club_id, entry in books.items():
        key = club_key({"series": entry.get("series"), "club_id": club_id})
        club = clubs.setdefault(key, {"key": key, "name": entry.get("series") or entry.get("title") or "Book club", "books": []})
        club["books"].append({"club_id": club_id, "title": entry.get("title"), "series_index": entry.get("series_index"),
                              "chapter_count": entry.get("chapter_count") or 0,
                              "invited": sorted(m for m in participants(club_id) if club_id not in progress_by.get(m, {})),
                              "may_invite": may_invite(club_id)})
    for club in clubs.values():
        club["books"].sort(key=lambda b: (_order(b["series_index"]), str(b["title"] or "")))
        order = {b["club_id"]: i for i, b in enumerate(club["books"])}
        before, running = {}, 0
        for b in club["books"]:
            before[b["club_id"]] = running
            running += b["chapter_count"]
        club["members"] = {}
        for member in everyone:
            positions = {b: e for b, e in progress_by[member].items() if b in order}
            started = [b for b, e in positions.items() if (e.get("percent") or 0) > 0]
            current = max(started, key=lambda b: order[b]) if started else None
            position = None
            if current:
                entry = positions[current]
                if (entry.get("percent") or 0) >= FINISHED:
                    position = before[current] + (entry.get("chapter_count") or 0)
                else:
                    position = before[current] + (entry.get("chapter") or 0)
            club["members"][member] = {
                "name": display_name(member),
                "books": positions,
                "current": current,
                "position": position,
            }
    return {
        "enabled": True,
        "me": MEMBER,
        "members": [{"id": m, "name": display_name(m)} for m in everyone],
        "clubs": sorted(clubs.values(), key=lambda c: c["name"].casefold()),
    }
