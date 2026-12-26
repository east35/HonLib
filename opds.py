"""The catalog an e-reader browses and downloads books from: OPDS 1.2, which is
Atom with agreed link names. Read only. app.py checks who is asking and hands
over the files; everything here turns the library scan into pages."""

import re
import unicodedata
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from io import BytesIO
from urllib.parse import urlencode

import library
import shelving

ATOM = "http://www.w3.org/2005/Atom"
DC = "http://purl.org/dc/terms/"
SEARCH = "http://a9.com/-/spec/opensearch/1.1/"
for _prefix, _uri in (("", ATOM), ("dc", DC), ("opensearch", SEARCH)):
    ET.register_namespace(_prefix, _uri)

NAVIGATION = "application/atom+xml;profile=opds-catalog;kind=navigation"
ACQUISITION = "application/atom+xml;profile=opds-catalog;kind=acquisition"

# CrossPoint holds at most 62 entries, and fewer when it is short of memory.
PAGE = 25

_NOT_XML = re.compile("[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\U00010000-\U0010ffff]")


def _text(value):
    """Metadata as XML can hold it: a stray control character would make the
    whole page unreadable."""
    return _NOT_XML.sub("", str(value or ""))


def _fold(value):
    """Lower case without accents, which are hard to type on an e-reader."""
    plain = unicodedata.normalize("NFKD", str(value or ""))
    return "".join(c for c in plain if not unicodedata.combining(c)).casefold()


def _order(value):
    """The library's order: no leading "The", and 2 before 10."""
    return [(0, int(part), "") if part.isdecimal() else (1, 0, part)
            for part in re.split(r"(\d+)", _fold(shelving.folder_key(value))) if part]


def _volume(book):
    try:
        return (0, float(book.get("series_index")))
    except (TypeError, ValueError):
        return (1, 0.0)


def _title_order(book):
    return (_order(book.get("title")), book["id"])


def _series_order(book):
    return (_volume(book), *_title_order(book))


def _authors(book):
    return book.get("authors") or library.author_list(book.get("author"))


# ---- Which books ------------------------------------------------------------

def newest(books):
    return sorted(books, key=lambda b: (-(b.get("added_at") or 0), *_title_order(b)))


def by_title(books):
    return sorted(books, key=_title_order)


def _shelves(books, names, key):
    """[(key, name, how many books)] in the library's order."""
    shelves = {}
    for book in books:
        for shelf, name in {key(name): name for name in names(book)}.items():
            if shelf:
                known = shelves.setdefault(shelf, [name, 0])
                known[1] += 1
    return sorted(((k, name, count) for k, (name, count) in shelves.items()), key=lambda s: (_order(s[1]), s[0]))


def authors(books):
    return _shelves(books, _authors, library.author_key)


def series(books):
    return _shelves(books, lambda b: [b["series"]] if b.get("series") else [], shelving.folder_key)


def by_author(books, key):
    return by_title(b for b in books if key and key in map(library.author_key, _authors(b)))


def in_series(books, key):
    return sorted((b for b in books if key and shelving.folder_key(b.get("series")) == key), key=_series_order)


def search(books, query):
    """Every word has to be somewhere in the title, author or series."""
    words = _fold(query).split()
    if not words:
        return []
    return by_title(b for b in books if all(
        word in _fold(f"{b.get('title')} {b.get('author')} {b.get('series') or ''}") for word in words))


# ---- Pages ------------------------------------------------------------------

def _add(parent, tag, text=None, ns=ATOM, **attributes):
    el = ET.SubElement(parent, f"{{{ns}}}{tag}", attributes)
    if text is not None:
        el.text = _text(text)
    return el


def _when(timestamp):
    return datetime.fromtimestamp(timestamp or 0, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _address(path, **query):
    query = {k: v for k, v in query.items() if v not in (None, "")}
    return f"{path}?{urlencode(query)}" if query else path


def _feed(path, title, kind, updated):
    feed = ET.Element(f"{{{ATOM}}}feed")
    _add(feed, "id", f"urn:honlib:catalog:{path}")
    _add(feed, "title", title)
    _add(feed, "updated", _when(updated))
    _add(_add(feed, "author"), "name", "HonLib")
    _add(feed, "link", rel="self", href=path, type=kind)
    _add(feed, "link", rel="start", href="/opds", type=NAVIGATION)
    _add(feed, "link", rel="search", href="/opds/search?q={searchTerms}", type="application/atom+xml")
    return feed


def _bytes(feed):
    return ET.tostring(feed, encoding="utf-8", xml_declaration=True)


def _page_of(items, page):
    """(the items on this page, its number, how many pages there are)"""
    pages = max(1, -(-len(items) // PAGE))
    page = min(max(1, page), pages)
    return items[(page - 1) * PAGE:page * PAGE], page, pages


def _paging(feed, items, page, pages, path, query, kind):
    _add(feed, "totalResults", len(items), ns=SEARCH)
    _add(feed, "itemsPerPage", PAGE, ns=SEARCH)
    _add(feed, "startIndex", (page - 1) * PAGE + 1, ns=SEARCH)
    if pages == 1:
        return
    for rel, number, shown in (("first", 1, page > 1), ("previous", page - 1, page > 1),
                               ("next", page + 1, page < pages), ("last", pages, page < pages)):
        if shown:
            _add(feed, "link", rel=rel, href=_address(path, **query, page=number), type=kind)


def _count(n):
    return "1 book" if n == 1 else f"{n} books"


def _folder(feed, path, title, about, href, kind, updated):
    entry = _add(feed, "entry")
    _add(entry, "id", f"urn:honlib:catalog:{path}")
    _add(entry, "title", title)
    _add(entry, "updated", _when(updated))
    _add(entry, "content", about, type="text")
    _add(entry, "link", rel="subsection", href=href, type=kind)


def _latest(books):
    return max((b.get("added_at") or 0 for b in books), default=0)


def root(books):
    updated = _latest(books)
    feed = _feed("/opds", "HonLib", NAVIGATION, updated)
    for path, title, about, kind in (
        ("/opds/new", "Recently added", "Newest first", ACQUISITION),
        ("/opds/titles", "Titles", _count(len(books)), ACQUISITION),
        ("/opds/authors", "Authors", "By last name", NAVIGATION),
        ("/opds/series", "Series", "In reading order", NAVIGATION),
    ):
        _folder(feed, path, title, about, path, kind, updated)
    return _bytes(feed)


def shelf_list(books, shelves, path, title, page):
    """The authors or the series, each opening its books."""
    updated = _latest(books)
    feed = _feed(path, title, NAVIGATION, updated)
    shown, page, pages = _page_of(shelves, page)
    _paging(feed, shelves, page, pages, path, {}, NAVIGATION)
    for key, name, count in shown:
        href = _address(path, name=key)
        _folder(feed, href, name, _count(count), href, ACQUISITION, updated)
    return _bytes(feed)


def _about(book):
    if not book.get("series"):
        return ""
    volume = str(book.get("series_index") or "")
    volume = re.sub(r"\.0+$", "", volume)
    return f"{book['series']}, book {volume}" if volume else book["series"]


def book_list(books, path, title, page, **query):
    feed = _feed(_address(path, **query), title, ACQUISITION, _latest(books))
    shown, page, pages = _page_of(books, page)
    _paging(feed, books, page, pages, path, query, ACQUISITION)
    for book in shown:
        entry = _add(feed, "entry")
        _add(entry, "id", f"urn:honlib:book:{book['id']}")
        _add(entry, "title", book.get("title"))
        for name in _authors(book):
            _add(_add(entry, "author"), "name", name)
        _add(entry, "updated", _when(book.get("added_at")))
        if book.get("genre"):
            _add(entry, "category", term=_text(book["genre"]), label=_text(book["genre"]))
        if _about(book):
            _add(entry, "summary", _about(book), type="text")
        if book.get("has_cover"):
            for rel in ("http://opds-spec.org/image", "http://opds-spec.org/image/thumbnail"):
                _add(entry, "link", rel=rel, href=f"/opds/cover/{book['id']}", type="image/jpeg")
        # CrossPoint looks for .epub in the address.
        _add(entry, "link", rel="http://opds-spec.org/acquisition", href=f"/opds/book/{book['id']}.epub",
             type="application/epub+zip", **({"length": str(book["size"])} if book.get("size") else {}))
    return _bytes(feed)


def plain_jpeg(content):
    """A cover as a baseline JPEG. The library's own are progressive, which
    CrossPoint can only draw at an eighth of their size."""
    from PIL import Image

    out = BytesIO()
    with Image.open(BytesIO(content)) as image:
        image.convert("RGB").save(out, format="JPEG", quality=82)
    return out.getvalue()
