import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

import app
import journal
import library
import progress
import shelving

OPF = """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    {identifier}<dc:title>{title}</dc:title><dc:creator id="a1">{author}</dc:creator>
    <dc:language>en</dc:language>{extra}
  </metadata>
  <manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest>
  <spine><itemref idref="c1"/></spine>
</package>"""


def make_epub(path, title="The Book", author="Terry Pratchett", extra="", identifier="urn:test:1"):
    path.parent.mkdir(parents=True, exist_ok=True)
    ident = f'<dc:identifier id="uid">{identifier}</dc:identifier>' if identifier else ""
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("mimetype", "application/epub+zip")
        zf.writestr("META-INF/container.xml", '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>'
                    '<rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
        zf.writestr("content.opf", OPF.format(title=title, author=author, extra=extra, identifier=ident))
        zf.writestr("c1.xhtml", '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Hi</p></body></html>')
    return path


class AuthorNameTests(unittest.TestCase):
    def test_last_first(self):
        for given, wanted in {
            "Terry Pratchett": "Pratchett, Terry", "Pratchett, Terry": "Pratchett, Terry",
            "Andy Weir;": "Weir, Andy", "James S.A. Corey": "Corey, James S. A.",
            "James S. A. Corey": "Corey, James S. A.", "J.R.R. Tolkien": "Tolkien, J. R. R.",
            "John de Lancie": "de Lancie, John", "Ursula K. Le Guin": "Le Guin, Ursula K.",
            "Van Morrison": "Morrison, Van", "Robert Downey, Jr.": "Downey, Robert, Jr.",
            "Homer": "Homer", "Unknown Author": "Unknown Author", "Various Authors": "Various Authors", "Ann Author": "Author, Ann", "Simon and Schuster Books": "Simon and Schuster Books",
            "Terry Pratchett & Neil Gaiman": "Pratchett, Terry & Gaiman, Neil", "": "",
        }.items():
            self.assertEqual(library.author_name(given), wanted)
            self.assertEqual(library.author_name(wanted), wanted)   # stable

    def test_a_name_in_either_order_is_one_author_in_journals(self):
        source = {"type": "author", "name": "Neal Stephenson"}
        self.assertTrue(journal.source_matches(source, {"author": "Stephenson, Neal"}))
        self.assertEqual(journal.book_series({"author": "Stephenson, Neal", "group": "Neal Stephenson"}), "")


class Base(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "books"
        self.root.mkdir()
        config = Path(temp.name) / "config"
        for target, name, value in ((progress, "PROGRESS_PATH", config / "progress.json"),
                                    (progress, "MOVES_PATH", config / "moves.json"),
                                    (app, "LIBRARY_FOLDER", str(self.root))):
            patch = mock.patch.object(target, name, value)
            patch.start()
            self.addCleanup(patch.stop)
        library.refresh_library(self.root)

    def read_for(self, rel):
        book_id = library.book_id_for_relpath(rel)
        progress.update_book_progress(book_id, cfi="epubcfi(/6/2!/4)", percent=0.4)
        progress.update_bookmark(book_id, cfi="epubcfi(/6/2!/4)", add=True)
        return book_id


class SeriesTests(Base):
    def series(self, extra, name="x.epub"):
        meta = library.read_book_metadata(make_epub(self.root / name, extra=extra))
        return meta["series"], meta["series_index"]

    def test_every_way_a_series_is_recorded(self):
        self.assertEqual(self.series('<meta name="calibre:series" content="Dune"/><meta name="calibre:series_index" content="3"/>'), ("Dune", "3"))
        self.assertEqual(self.series('<meta xmlns="" name="calibre:series" content="Dune"/>', "04 - x.epub"), ("Dune", "04"))
        self.assertEqual(self.series(
            '<meta property="belongs-to-collection" id="s">The Expanse</meta>'
            '<meta refines="#s" property="collection-type">series</meta>'
            '<meta refines="#s" property="group-position">2.5</meta>'), ("The Expanse", "2.5"))
        self.assertEqual(self.series(""), (None, None))

    def test_editing_keeps_what_was_not_edited_and_stays_readable(self):
        path = make_epub(self.root / "x.epub", extra='<meta property="belongs-to-collection" id="s">Dune</meta><meta refines="#s" property="group-position">2</meta>')
        meta = library.write_book_metadata(path, author="Frank Herbert")
        self.assertEqual((meta["title"], meta["raw_author"], meta["series"], meta["series_index"]), ("The Book", "Herbert, Frank", "Dune", "2"))
        meta = library.write_book_metadata(path, series="Other", series_index="1")
        self.assertEqual((meta["series"], meta["series_index"]), ("Other", "1"))
        self.assertIsNone(library.write_book_metadata(path, series="")["series"])


class MoveTests(Base):
    def test_everything_travels(self):
        rel = "Neal Stephenson/old.epub"
        path = make_epub(self.root / rel, title="Zodiac", author="Neal Stephenson")
        path.with_suffix(".opf").write_text("side")
        key = library.refresh_library(self.root)[0]["key"]
        old = self.read_for(rel)
        new_rel = shelving.update_book(self.root, rel, {"author": "Neal Stephenson"}, exact=True)
        self.assertEqual(new_rel, "Stephenson, Neal/Zodiac.epub")
        new = library.book_id_for_relpath(new_rel)
        data = progress.load_progress()
        self.assertEqual((list(data["books"]), list(data["bookmarks"])), ([new], [new]))
        self.assertTrue((self.root / "Stephenson, Neal/Zodiac.opf").exists())
        self.assertFalse((self.root / "Neal Stephenson").exists())
        book = library.refresh_library(self.root)[0]
        self.assertEqual(book["key"], key)
        # A device still using the old id, or a reader still holding the old file.
        self.assertEqual(app._current_book_id(old), new)
        self.assertEqual(app._crosspoint_sync_book(shelving.crosspoint_sync.filename_document_id("old.epub"))[0]["id"], new)
        # A different book later filed at the old path is never redirected.
        make_epub(self.root / rel, identifier="urn:test:2")
        library.refresh_library(self.root)
        self.assertEqual(app._current_book_id(old), old)

    def test_a_book_without_an_identifier_keeps_its_passages(self):
        make_epub(self.root / "a/x.epub", identifier=None)
        key = library.refresh_library(self.root)[0]["key"]
        self.assertTrue(key.startswith("ta:"))
        rel = shelving.update_book(self.root, "a/x.epub", {"author": "Someone Else", "title": "New"})
        rel = shelving.update_book(self.root, rel, {"title": "Newer"})
        self.assertEqual(library.refresh_library(self.root)[0]["key"], key)

    def test_moving_back_again(self):
        rel = "a/x.epub"
        make_epub(self.root / rel, title="One")
        old = self.read_for(rel)
        first = shelving.update_book(self.root, rel, {"title": "One"})
        second = shelving.update_book(self.root, first, {"title": "Two"})
        third = shelving.update_book(self.root, second, {"title": "One"})
        self.assertEqual(first, third)
        wanted = library.book_id_for_relpath(third)
        library.refresh_library(self.root)
        for old_id in (old, library.book_id_for_relpath(second), wanted):
            self.assertEqual(app._current_book_id(old_id), wanted)
        self.assertEqual(list(progress.load_progress()["books"]), [wanted])

    def test_a_failed_move_puts_everything_back(self):
        rel = "a/x.epub"
        path = make_epub(self.root / rel)
        self.read_for(rel)
        original, saved = path.read_bytes(), progress.load_progress()
        real = progress.save_progress
        calls = []

        def fail_once(data):
            calls.append(1)
            if len(calls) == 1:
                raise OSError("disk full")
            real(data)
        with mock.patch.object(progress, "save_progress", fail_once), self.assertRaises(OSError):
            shelving.update_book(self.root, rel, {"title": "New"})
        self.assertEqual(path.read_bytes(), original)
        self.assertEqual(progress.load_progress(), saved)
        self.assertEqual(progress.moved_book(library.book_id_for_relpath(rel)), library.book_id_for_relpath(rel))
        self.assertEqual([p.name for p in self.root.rglob("*.epub")], ["x.epub"])

    def test_never_overwrites_another_book(self):
        make_epub(self.root / "Pratchett, Terry/Same.epub", title="Same")
        make_epub(self.root / "b/x.epub", title="Same", identifier="urn:test:2")
        self.assertEqual(shelving.update_book(self.root, "b/x.epub"), "Pratchett, Terry/Same (2).epub")

    def test_club_books_are_not_edited(self):
        path = make_epub(self.root / "a/x.epub")
        library.write_club_id(path, "club-1234")
        original = path.read_bytes()
        with self.assertRaises(ValueError):
            shelving.update_book(self.root, "a/x.epub", {"title": "New"})
        self.assertEqual(path.read_bytes(), original)


if __name__ == "__main__":
    unittest.main()
