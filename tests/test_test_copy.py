from pathlib import Path
from unittest.mock import patch

import app
from tests.test_access import GOOD, AccessCase


class TestCopyTests(AccessCase):
    def answers(self):
        """An answer of each kind: signed out, refused, and signed in."""
        self.use(password=GOOD)
        out = self.client()
        books = Path(self.temp.name) / "books"
        books.mkdir()
        with patch.object(app, "LIBRARY_FOLDER", str(books)), \
                patch.object(app, "current_library_folder", lambda: str(books)):
            inside, _ = self.sign_in()
            return [out.get("/login"), out.get("/api/library"), inside.get("/api/library")]

    def test_a_test_copy_says_so_before_anyone_signs_in(self):
        with patch.object(app, "TEST_COPY", True):
            page, refused, library = self.answers()
        self.assertEqual([r.status_code for r in (page, refused, library)], [200, 401, 200])
        for r in (page, refused, library):
            self.assertEqual(r.headers.get("X-HonLib-Test"), "1")
        self.assertIn(b"HonLib Test", page.data)
        self.assertIs(library.json["test"], True)

    def test_a_real_copy_never_does(self):
        page, refused, library = self.answers()
        for r in (page, refused, library):
            self.assertNotIn("X-HonLib-Test", r.headers)
        self.assertNotIn(b"HonLib Test", page.data)
        self.assertNotIn("test", library.json)
