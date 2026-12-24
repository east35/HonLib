import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import app
import library
import progress
from acquisition.sites import standard_ebooks
from tests.fixtures.make_split_chapter_epub import make_epub

EPUB = "application/epub+zip"


class StagingTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.books, self.staging = self.root / "books", self.root / "staging"
        self.books.mkdir()
        self.staging.mkdir()
        for p in (patch.object(app, "LIBRARY_FOLDER", str(self.books)),
                  patch.object(app, "STAGING_FOLDER", str(self.staging)),
                  patch.object(progress, "PROGRESS_PATH", self.root / "progress.json")):
            p.start()
            self.addCleanup(p.stop)
        library.refresh_library(self.books)
        self.client = app.app.test_client()

    def stage(self, name="a.epub", **options):
        make_epub(self.staging / name, **options)
        return self.items()[0]

    def items(self):
        return self.client.get("/api/staging").get_json()["items"]

    def upload(self, body, name="My Book.epub", content_type=EPUB):
        return self.client.post("/api/staging/upload", query_string={"name": name}, data=body, content_type=content_type)

    def test_upload_puts_a_book_in_staging_without_replacing_another(self):
        make_epub(self.root / "x.epub")
        body = (self.root / "x.epub").read_bytes()
        names = [self.upload(body, name).get_json()["filename"] for name in ("My Book.epub", "../../My Book.epub", "C:\\x\\My Book.EPUB", "")]
        self.assertEqual(names, ["My Book.epub", "My Book (2).epub", "My Book (3).epub", "Book.epub"])
        self.assertEqual(len(self.items()), 4)
        self.assertEqual(list((self.staging / ".incoming").iterdir()), [])

    def test_upload_refuses_what_is_not_a_book(self):
        self.assertEqual(self.upload(b"hello").status_code, 400)
        self.assertEqual(self.upload(b"x", content_type="multipart/form-data; boundary=x").status_code, 415)
        with patch.object(app, "MAX_UPLOAD", 10):
            self.assertEqual(self.upload(b"x" * 11).status_code, 413)
        self.assertEqual(self.items(), [])

    def test_every_book_is_listed_and_can_be_discarded(self):
        make_epub(self.staging / "good.epub")
        (self.staging / "broken.epub").write_text("nope")
        items = {i["filename"]: i for i in self.items()}
        self.assertEqual({n: i["readable"] for n, i in items.items()}, {"good.epub": True, "broken.epub": False})
        broken = items["broken.epub"]["id"]
        self.assertEqual(self.client.post(f"/api/staging/{broken}/import", json={}).status_code, 400)
        self.assertEqual(self.client.post(f"/api/staging/{broken}/discard").status_code, 415)
        self.assertEqual(self.client.post(f"/api/staging/{broken}/discard", json={}).status_code, 200)
        self.assertEqual([p.name for p in self.staging.glob("*.epub")], ["good.epub"])
        self.assertEqual(self.client.post(f"/api/staging/{broken}/discard", json={}).status_code, 404)

    def test_a_second_copy_needs_a_yes_and_no_leaves_the_file_alone(self):
        make_epub(self.books / "Author" / "Book.epub", title="Book", author="Ann Author")
        library.refresh_library(self.books)
        same_file = self.stage(title="Book", author="Ann Author")
        self.assertEqual(same_file["in_library"], "Book")
        before = (self.staging / "a.epub").read_bytes()
        refused = self.client.post(f"/api/staging/{same_file['id']}/import", json={"title": "Changed"})
        self.assertEqual(refused.status_code, 409)
        self.assertTrue(refused.get_json()["duplicate"])
        self.assertEqual((self.staging / "a.epub").read_bytes(), before)
        done = self.client.post(f"/api/staging/{same_file['id']}/import", json={"allow_duplicate": True})
        self.assertEqual(len(done.get_json()["books"]), 2)

    def test_the_same_title_and_author_from_another_publisher_counts_too(self):
        make_epub(self.books / "Book.epub", title="Book", author="Ann Author")
        library.refresh_library(self.books)
        item = self.stage(title="Bok", author="Unknown", identifier="urn:other")
        self.assertIsNone(item["in_library"])
        path = f"/api/staging/{item['id']}/import"
        self.assertEqual(self.client.post(path, json={"title": "book", "author": "Author, Ann"}).status_code, 409)
        self.assertEqual(self.client.post(path, json={"title": "Book 2", "author": "Author, Ann"}).status_code, 200)

    def test_a_renamed_file_keeps_its_place_and_an_absent_one_is_a_404(self):
        make_epub(self.books / "Book.epub")
        book = self.client.post("/api/library/refresh").get_json()["books"][0]
        self.client.post("/api/progress", json={"book_id": book["id"], "cfi": "epubcfi(/6/4)", "percent": 0.5})
        self.client.get("/api/library")
        (self.books / "Shelf").mkdir()
        (self.books / "Book.epub").rename(self.books / "Shelf" / "Renamed.epub")
        moved = self.client.post("/api/library/refresh").get_json()["books"][0]
        self.assertNotEqual(moved["id"], book["id"])
        self.assertEqual(moved["percent"], 0.5)
        shown = self.client.get("/api/progress").get_json()
        self.assertEqual(shown["books"][moved["id"]]["cfi"], "epubcfi(/6/4)")
        self.assertNotIn("keys", shown)
        self.assertEqual(self.client.get(f"/api/book/{book['id']}/file").status_code, 404)

    def locked(self, folder):
        folder.chmod(0o555)
        self.addCleanup(folder.chmod, 0o755)

    @unittest.skipIf(os.geteuid() == 0, "root can write anywhere")
    def test_a_folder_it_cannot_write_to_is_named(self):
        item = self.stage()
        self.locked(self.books)
        with patch.object(app, "CONTAINER_MODE", True):
            answer = self.client.post(f"/api/staging/{item['id']}/import", json={})
        self.assertEqual(answer.get_json()["error"], "HonLib can't write to its books folder. Set PUID and PGID in .env to that folder's owner, then start HonLib again.")
        self.locked(self.staging)
        for answer in (self.client.post(f"/api/staging/{item['id']}/discard", json={}), self.upload((self.staging / "a.epub").read_bytes())):
            self.assertIn("can't write to its staging folder", answer.get_json()["error"])

    @unittest.skipIf(os.geteuid() == 0, "root can write anywhere")
    def test_folders_where_saving_fails_unseen_are_reported_up_front(self):
        settings, notes = self.root / "settings", self.root / "notes"
        settings.mkdir()
        with patch.object(app, "CONFIG_DIR", settings), patch.object(app.journal, "JOURNAL_DIR", notes / "not-yet"):
            self.assertEqual(self.client.get("/api/features").get_json()["cant_write"], [])
            self.locked(settings)
            self.assertIn("settings folder", self.client.get("/api/features").get_json()["cant_write"][0])

    def test_books_are_listed_when_only_their_places_cannot_be_read(self):
        make_epub(self.books / "Book.epub")
        progress.PROGRESS_PATH.mkdir()  # there, but not something that can be read
        self.assertEqual(self.client.get("/api/progress").status_code, 503)
        for answer in (self.client.post("/api/library/refresh"), self.client.get("/api/library")):
            self.assertEqual([b["percent"] for b in answer.get_json()["books"]], [0])
        gone = self.client.post(f"/api/book/{answer.get_json()['books'][0]['id']}/delete", json={})
        self.assertEqual((gone.status_code, gone.get_json()["books"]), (200, []))

    def test_a_download_from_the_plugin_that_is_no_book_is_removed(self):
        def download(result, folder, **_):
            path = Path(folder) / "junk.epub"
            path.write_text("junk")
            return path
        jid = app.new_job("irc-download")
        with patch.object(app, "irc", SimpleNamespace(client=SimpleNamespace(download=download))):
            app.run_irc_download(jid, {})
        self.assertIn("not a valid EPUB", app.jobs[jid]["error"])
        self.assertEqual(list(self.staging.glob("*.epub")), [])


class Reply:
    def __init__(self, body=b"", kind="text/html"):
        self.content, self.text, self.headers = body, body.decode("latin-1"), {"content-type": kind}

    def raise_for_status(self):
        pass

    def iter_content(self, chunk_size):
        yield self.content

    def close(self):
        pass

    __enter__ = lambda self: self
    __exit__ = lambda self, *_: None


class StandardEbooksTests(unittest.TestCase):
    PAGE = "https://standardebooks.org/ebooks/a/b"
    THANKS = b'<html><head><meta http-equiv="refresh" content="0; url=%s"/></head></html>'

    def download(self, answers, url=PAGE):
        with tempfile.TemporaryDirectory() as out, patch.object(standard_ebooks.requests, "get", side_effect=lambda u, **_: answers[u]):
            try:
                path = standard_ebooks.download(url, out, log=lambda line: None)
                return path.name, path.read_bytes()
            finally:
                self.assertEqual(list(Path(out).glob("*.part")), [])

    def test_the_page_of_thanks_is_followed_to_the_book(self):
        file = self.PAGE + "/downloads/a_b.epub"
        self.assertEqual(self.download({
            self.PAGE: Reply(b'<a href="/ebooks/a/b/downloads/a_b.epub">Compatible epub</a>'),
            file: Reply(self.THANKS % b"/ebooks/a/b/downloads/a_b.epub?download-token=1.f"),
            file + "?download-token=1.f": Reply(b"PK-book", EPUB),
        }), ("a_b.epub", b"PK-book"))

    def test_it_never_follows_a_link_to_another_site(self):
        file = self.PAGE + "/downloads/a_b.epub"
        for page in (self.THANKS % b"http://192.168.1.1/x.epub", b"<html></html>"):
            with self.assertRaisesRegex(ValueError, "web page instead"):
                self.download({file: Reply(page)}, url=file)
        self.assertFalse(standard_ebooks.match("file://standardebooks.org/x"))


if __name__ == "__main__":
    unittest.main()
