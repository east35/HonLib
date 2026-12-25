import hashlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import app
import library
from tests.fixtures.make_split_chapter_epub import make_epub


class FileFactsTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_the_hash_follows_the_contents_and_is_read_once(self):
        book = self.root / "a.epub"
        book.write_bytes(b"one")
        with patch.object(library.hashlib, "file_digest", wraps=hashlib.file_digest) as read:
            first = library._file_facts(book)
            self.assertEqual(library._file_facts(book), first)
            self.assertEqual(read.call_count, 1)
        self.assertEqual(first, {"size": 3, "sha256": hashlib.sha256(b"one").hexdigest()})
        book.write_bytes(b"three")
        self.assertEqual(library._file_facts(book)["sha256"], hashlib.sha256(b"three").hexdigest())

    def test_the_list_describes_the_file_it_hands_out_and_parts_of_it(self):
        (self.root / "Author").mkdir()
        make_epub(self.root / "Author" / "book.epub")
        with patch.object(app, "current_library_folder", lambda: str(self.root)), \
                patch.object(app, "access", app.access_control.Access(self.root / "config", open_to_all=True)):
            client = app.app.test_client()
            book = client.post("/api/library/refresh", json={}).json["books"][0]
            whole = client.get(f"/api/book/{book['id']}/file").data
            self.assertEqual((len(whole), hashlib.sha256(whole).hexdigest()), (book["size"], book["sha256"]))
            rest = client.get(f"/api/book/{book['id']}/file", headers={"Range": "bytes=100-"})
            self.assertEqual((rest.status_code, rest.data), (206, whole[100:]))

    def test_a_file_that_is_gone_doesnt_stop_the_scan(self):
        self.assertEqual(library._file_facts(self.root / "gone.epub"), {})
