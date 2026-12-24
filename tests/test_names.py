import os
import tempfile
import unittest
import zipfile
from pathlib import Path

import journal
import library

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


class SeriesTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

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

    def test_library_scan_exposes_the_file_timestamp_as_date_added(self):
        path = make_epub(self.root / "x.epub")
        os.utime(path, (1_700_000_000, 1_700_000_000))
        self.assertEqual(library.scan_library(self.root)[0]["added_at"], 1_700_000_000)


if __name__ == "__main__":
    unittest.main()
