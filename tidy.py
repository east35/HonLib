"""Clean up a library: one "Last, First" name per author, series in folders of
their own, everything else under its author. Titles are never changed.

    python tidy.py                        show what would change
    python tidy.py --apply                do it, then check nothing was lost
    python tidy.py --fix fixes.json ...   corrections: {"path": {"author": "..."}}

Stop HonLib and back up the library and config before --apply: the running app
could otherwise save a reading position halfway through a move.
"""

import argparse
import hashlib
import json
import os
import sys
from pathlib import Path

import journal
import library
import progress
import shelving


def plan(root, fixes=None):
    fixes = dict(fixes or {})
    steps = []
    for path in sorted(Path(root).resolve().rglob("*.epub")):
        rel = path.relative_to(Path(root).resolve()).as_posix()
        meta = library.read_book_metadata(path)
        fix = fixes.pop(rel, {})
        if set(fix) - {"author"}:
            raise ValueError(f"Only authors can be corrected here: {rel}")
        changes = {}
        author = library.author_name(fix.get("author") or meta["author"])
        if author != meta["raw_author"] and not meta["club_id"]:
            changes = {"author": author, "series": meta["series"] or "", "series_index": meta["series_index"] or ""}
        dest = shelving.destination_for(root, {**meta, **changes}, current=path, exact=True)
        new = dest.relative_to(Path(root).resolve()).as_posix()
        if changes or new != rel:
            steps.append({"from": rel, "to": new, "changes": changes, "was": meta["raw_author"]})
    if fixes:
        raise ValueError(f"No such book: {', '.join(fixes)}")
    return steps


def snapshot(root):
    """Everything that must survive, by the book's permanent key."""
    saved = progress.load_progress()
    books = {}
    for book in library.refresh_library(root):
        if book["key"] in books:
            raise ValueError(f"Two books share one identity: {book['path']}")
        books[book["key"]] = {
            "title": book["title"], "series": book["series"],
            "index": shelving.format_series_index(book["series_index"]),
            "progress": saved["books"].get(book["id"]),
            "bookmarks": saved["bookmarks"].get(book["id"]),
            "spine": library.book_chapters(library.resolve_book_path(root, book["path"])),
        }
    notes = {}
    for kind in journal.KINDS:
        for path in sorted((journal.JOURNAL_DIR / kind).glob("*.json")):
            notes[f"{kind}/{path.name}"] = hashlib.sha256(path.read_bytes()).hexdigest()
    linked = sorted(
        path.name for path in (journal.JOURNAL_DIR / "passages").glob("*.json")
        if (json.loads(path.read_text(encoding="utf-8")).get("source") or {}).get("book_key") in books)
    return {"books": books, "journal files": notes, "linked passages": linked,
            "progress entries": len(saved["books"]), "bookmark entries": len(saved["bookmarks"])}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--fix", type=Path)
    args = parser.parse_args()
    root = os.environ["EBOOK_LIB_FOLDER"]
    steps = plan(root, json.loads(args.fix.read_text(encoding="utf-8")) if args.fix else None)
    for step in steps:
        if step["from"] != step["to"]:
            print(f"move    {step['from']}\n     -> {step['to']}")
        if step["changes"]:
            print(f"author  {step['was']} -> {step['changes']['author']}   [{step['to']}]")
    moves = sum(s["from"] != s["to"] for s in steps)
    print(f"\n{moves} files to move, {sum(bool(s['changes']) for s in steps)} authors to rewrite")
    if not args.apply:
        return 0
    before = snapshot(root)
    done = []
    manifest = progress.CONFIG_DIR / "tidy-manifest.json"
    for step in steps:
        new = shelving.update_book(root, step["from"], step["changes"], exact=True)
        done.append({**step, "to": new})
        manifest.write_text(json.dumps(done, indent=2, ensure_ascii=False), encoding="utf-8")
    after = snapshot(root)
    failed = [name for name in before if before[name] != after[name]]
    for name in before:
        size = before[name] if isinstance(before[name], int) else len(before[name])
        print(f"{'CHANGED' if name in failed else 'ok':8}{name} ({size})")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
