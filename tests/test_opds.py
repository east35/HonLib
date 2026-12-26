import hashlib
import tempfile
import unittest
import xml.etree.ElementTree as ET
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

import access
import app
import library
import opds
from tests.fixtures.make_split_chapter_epub import make_epub

A = f"{{{opds.ATOM}}}"
LOGIN = ("reader", "sync-only-secret")


def book(n, title, author="Ann Author", **extra):
    return {"id": f"id{n}", "title": title, "author": library.author_name(author),
            "authors": library.author_list(author), "series": None, "series_index": None,
            "genre": None, "added_at": n, "size": 10, "has_cover": False, **extra}


def titles(xml):
    return [e.findtext(f"{A}title") for e in ET.fromstring(xml).iter(f"{A}entry")]


def link(el, rel):
    return next((x.get("href") for x in el.findall(f"{A}link") if x.get("rel") == rel), None)


class PageTests(unittest.TestCase):
    def test_every_book_is_reached_once_by_following_next(self):
        books = [book(n, f"Book {n}") for n in range(1, 61)]
        seen, page = [], 1
        while page:
            xml = opds.book_list(opds.by_title(books), "/opds/titles", "Titles", page)
            seen += titles(xml)
            self.assertLessEqual(len(titles(xml)), opds.PAGE)
            href = link(ET.fromstring(xml), "next")
            page = int(href.rsplit("=", 1)[1]) if href else None
        self.assertEqual(seen, [f"Book {n}" for n in range(1, 61)])

    def test_a_page_past_the_end_is_the_last_one(self):
        books = [book(n, f"Book {n}") for n in range(30)]
        self.assertEqual(len(titles(opds.book_list(books, "/opds/titles", "T", 99))), 5)
        self.assertEqual(len(titles(opds.book_list(books, "/opds/titles", "T", -3))), opds.PAGE)
        self.assertEqual(titles(opds.book_list([], "/opds/titles", "T", 1)), [])

    def test_awkward_titles_survive(self):
        name = 'Tom & "Jerry" <b>\x07 – Ünï 😀'
        self.assertEqual(titles(opds.book_list([book(1, name)], "/opds/titles", "T", 1)), [name.replace("\x07", "")])

    def test_order(self):
        books = [book(1, "The Zebra"), book(2, "Apple"), book(3, "Volume 10"), book(4, "Volume 2"), book(5, "Éclair")]
        self.assertEqual([b["title"] for b in opds.by_title(books)], ["Apple", "Éclair", "Volume 2", "Volume 10", "The Zebra"])
        self.assertEqual([b["id"] for b in opds.newest(books)][:2], ["id5", "id4"])

    def test_a_series_is_in_reading_order(self):
        books = [book(n, t, series=s, series_index=i) for n, t, s, i in (
            (1, "C", "The Saga", "10"), (2, "B", "Saga", "2"), (3, "A", "Saga", "2.5"), (4, "Extra", "Saga", None), (5, "Other", None, None))]
        shelves = opds.series(books)
        self.assertEqual([(k, count) for k, _, count in shelves], [("saga", 4)])
        self.assertEqual([b["title"] for b in opds.in_series(books, "saga")], ["B", "A", "C", "Extra"])
        self.assertEqual(opds.in_series(books, ""), [])

    def test_a_book_is_under_each_of_its_authors(self):
        books = [book(1, "Omens", "Terry Pratchett & Neil Gaiman"), book(2, "Mort", "Pratchett, Terry")]
        shelves = opds.authors(books)
        self.assertEqual([(name, count) for _, name, count in shelves], [("Gaiman, Neil", 1), ("Pratchett, Terry", 2)])
        self.assertEqual([b["title"] for b in opds.by_author(books, shelves[1][0])], ["Mort", "Omens"])

    def test_search(self):
        books = [book(1, "Les Misérables", "Victor Hugo"), book(2, "Mort", "Terry Pratchett", series="Discworld")]
        for query, found in (("miserables", 1), ("terry pratchett", 1), ("MORT discworld", 1), ("mort hugo", 0), ("  ", 0)):
            self.assertEqual(len(opds.search(books, query)), found, query)

    def test_covers_are_not_progressive(self):
        from PIL import Image
        out = BytesIO()
        Image.new("RGB", (40, 60), "red").save(out, format="JPEG", progressive=True)
        with Image.open(BytesIO(opds.plain_jpeg(out.getvalue()))) as image:
            self.assertEqual((image.format, image.size), ("JPEG", (40, 60)))
            self.assertFalse(image.info.get("progressive"))


class RouteTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / "books"
        self.root.mkdir()
        self.path = self.root / "Störy & Co.epub"
        make_epub(self.path)
        (Path(self.temp.name) / "secret.epub").write_bytes(b"outside")
        self.use(LIBRARY_FOLDER=str(self.root), CROSSPOINT_SYNC_USERNAME=LOGIN[0], CROSSPOINT_SYNC_PASSWORD=LOGIN[1],
                 sync_throttle=access.Throttle(),
                 access=access.Access(Path(self.temp.name) / "config", password="website password"))
        library.refresh_library(self.root)
        self.addCleanup(library._cache.update, {"root": None, "at": 0, "books": None})
        self.client = app.app.test_client()
        self.book = library.scan_library(self.root)[0]

    def use(self, **values):
        for name, value in values.items():
            p = patch.object(app, name, value)
            p.start()
            self.addCleanup(p.stop)

    def get(self, path, auth=LOGIN, **extra):
        return self.client.get(path, auth=auth, **extra)

    def test_browse_from_the_start_to_the_exact_file(self):
        start = self.get("/opds")
        self.assertEqual(start.status_code, 200)
        self.assertIn("application/atom+xml", start.content_type)
        self.assertEqual(titles(start.data), ["Recently added", "Titles", "Authors", "Series"])
        for entry in ET.fromstring(start.data).iter(f"{A}entry"):
            self.assertEqual(self.get(link(entry, "subsection")).status_code, 200)
        people = self.get("/opds/authors")
        person = next(ET.fromstring(people.data).iter(f"{A}entry"))
        entry = next(ET.fromstring(self.get(link(person, "subsection")).data).iter(f"{A}entry"))
        href = link(entry, "http://opds-spec.org/acquisition")
        self.assertTrue(href.endswith(".epub"))
        got = self.get(href)
        self.assertEqual(hashlib.sha256(got.data).digest(), hashlib.sha256(self.path.read_bytes()).digest())
        self.assertEqual(got.mimetype, "application/epub+zip")
        self.assertIn("St%C3%B6ry%20&%20Co.epub", got.headers["Content-Disposition"])
        got.close()

    def test_a_download_can_pick_up_where_it_stopped(self):
        got = self.get(f"/opds/book/{self.book['id']}.epub", headers={"Range": "bytes=100-"})
        self.assertEqual((got.status_code, got.data), (206, self.path.read_bytes()[100:]))
        got.close()

    def test_search_and_a_trailing_slash(self):
        self.assertEqual(titles(self.get("/opds/search", query_string={"q": self.book["title"]}).data), [self.book["title"]])
        self.assertEqual(titles(self.get("/opds/search?q=nothing-like-it").data), [])
        self.assertEqual(self.get("/opds/").status_code, 200)

    def test_nothing_without_the_right_login(self):
        for path in ("/opds", "/opds/", "/opds/titles", "/opds/search?q=a", f"/opds/book/{self.book['id']}.epub", "/opds/cover/x", "/opds/none"):
            for auth in (None, ("reader", "wrong"), ("someone", LOGIN[1])):
                self.use(sync_throttle=access.Throttle())
                refused = self.get(path, auth=auth)
                self.assertEqual(refused.status_code, 401, path)
                self.assertIn("Basic", refused.headers["WWW-Authenticate"])
                self.assertNotIn(self.book["title"].encode(), refused.data)

    def test_off_until_both_are_set(self):
        for name in ("CROSSPOINT_SYNC_USERNAME", "CROSSPOINT_SYNC_PASSWORD"):
            with patch.object(app, name, ""):
                for auth in (LOGIN, ("", ""), None):
                    self.assertEqual(self.get("/opds", auth=auth).status_code, 404)

    def test_guessing_waits_and_asking_without_a_password_is_not_a_guess(self):
        for _ in range(20):
            self.assertEqual(self.get("/opds", auth=None).status_code, 401)
        self.assertEqual(self.get("/opds").status_code, 200)
        answers = [self.get("/opds", auth=("reader", "wrong")) for _ in range(8)]
        self.assertEqual(answers[-1].status_code, 429)
        self.assertIn("Retry-After", answers[-1].headers)
        # The same guesses count against place sync.
        self.assertEqual(self.client.get("/users/auth").status_code, 429)

    def test_the_login_opens_nothing_else(self):
        self.assertEqual(self.get("/opds").status_code, 200)
        for path in ("/api/library", "/api/e-reader", f"/api/book/{self.book['id']}/file", "/opdsx"):
            self.assertIn(self.get(path).status_code, (302, 401), path)
        for method in ("post", "put", "delete"):
            self.assertEqual(getattr(self.client, method)("/opds/titles", auth=LOGIN).status_code, 405)

    def test_only_books_in_the_library(self):
        for name in ("nope", "..%2Fsecret", "../secret"):
            self.assertEqual(self.get(f"/opds/book/{name}.epub").status_code, 404, name)
        self.assertEqual(self.get("/opds/authors?name=nobody").status_code, 404)

    def test_what_to_type_never_has_the_password(self):
        there = {"base_url": "http://books.example"}
        self.client.post("/login", data={"password": "website password"}, **there)
        shown = self.client.get("/api/e-reader", **there)
        self.assertEqual(shown.json, {"on": True, "username": "reader", "address": "http://books.example"})
        self.assertNotIn(LOGIN[1].encode(), shown.data)
        self.use(COOKIE_SECURE=True)
        self.assertEqual(self.client.get("/api/e-reader", **there).json["address"], "https://books.example")
        self.use(CROSSPOINT_SYNC_PASSWORD="")
        self.assertEqual(self.client.get("/api/e-reader", **there).json["on"], False)
        self.assertEqual(self.client.get("/api/e-reader", **there).json["username"], "")


if __name__ == "__main__":
    unittest.main()
