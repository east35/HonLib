import json
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch

import app
import club
import library
import progress
import shared
from tests.fixtures.make_split_chapter_epub import make_epub


class SharedTests(unittest.TestCase):
    """Three copies on one server, one at a time in one process."""

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        for who in ("alex", "sam", "kim"):
            (self.root / who / "books").mkdir(parents=True)
        self.add_file("alex", "One", series="Saga")
        self.add_file("sam", "Two")

    def add_file(self, who, title, **options):
        path = self.root / who / "books" / f"{title}.epub"
        make_epub(path, title=title, author="Ann Author", identifier=f"urn:{title}", **options)
        return path

    @contextmanager
    def as_(self, who):
        base = self.root / who
        with patch.object(app, "LIBRARY_FOLDER", str(base / "books")), patch.object(app, "CONFIG_DIR", base), \
                patch.object(app, "STAGING_FOLDER", str(base / "staging")), \
                patch.object(app, "access", app.access_control.Access(base, open_to_all=True)), \
                patch.object(progress, "PROGRESS_PATH", base / "progress.json"), \
                patch.object(shared, "SHARED_DIR", self.root / "shared"), patch.object(shared, "MEMBER", who):
            library.refresh_library(base / "books")
            yield app.app.test_client()

    def on(self, *people):
        for who in people or ("alex", "sam", "kim"):
            with self.as_(who) as c:
                self.assertEqual(c.post("/api/shared", json={"on": True}).status_code, 200)

    def seen_by(self, who):
        with self.as_(who) as c:
            return {b["title"]: b for b in c.get("/api/shared").json["books"]}

    def add(self, who, title):
        sha = self.seen_by(who)[title]["id"]
        with self.as_(who) as c:
            return c.post(f"/api/shared/{sha}/add", json={})

    def test_everyone_sees_every_book_once_and_who_requested_it(self):
        self.on()
        books = self.seen_by("kim")
        self.assertEqual({t: b["requested_by"] for t, b in books.items()}, {"One": ["Alex"], "Two": ["Sam"]})

    def test_what_you_have_is_left_out_however_you_got_it(self):
        self.on()
        self.assertEqual(list(self.seen_by("alex")), ["Two"])
        self.add("kim", "One")
        self.assertEqual(list(self.seen_by("kim")), ["Two"])
        with self.as_("alex") as c:
            [book] = c.get("/api/library").json["books"]
            c.post(f"/api/book/{book['id']}/private", json={"book": True})
        self.assertEqual(list(self.seen_by("alex")), ["Two"])

    def test_a_book_that_joins_the_club_is_shared_as_the_club_has_it(self):
        self.on()
        with patch.object(club, "CLUB_DIR", self.root / "club"):
            for who in ("alex", "sam"):
                with self.as_(who), patch.object(club, "MEMBER", who):
                    app._club_publish()
            before = self.seen_by("kim")["One"]["id"]
            with self.as_("alex") as c, patch.object(club, "MEMBER", "alex"):
                [book] = c.get("/api/library").json["books"]
                self.assertEqual(c.post(f"/api/book/{book['id']}/club", json={"members": ["sam"]}).json["asked"], ["Sam"])
            self.assertNotEqual(self.seen_by("kim")["One"]["id"], before)
            # Adding it from Shared is getting the book, not joining the club.
            self.add("sam", "One")
            with self.as_("sam") as c, patch.object(club, "MEMBER", "sam"):
                mine = next(b for b in c.get("/api/library").json["books"] if b["title"] == "One")
                self.assertIsNone(mine["club_id"])
                [offer] = c.get("/api/club").json["offers"]
                self.assertTrue(offer["have"])
                self.assertEqual(c.post(f"/api/club/{offer['club_id']}/join", json={}).status_code, 200)
                mine = next(b for b in c.get("/api/library").json["books"] if b["title"] == "One")
                self.assertEqual(mine["club_id"], offer["club_id"])
            seen = self.seen_by("kim")
        self.assertEqual(seen["One"]["requested_by"], ["Alex", "Sam"])
        self.assertEqual(len(seen), 2)

    def test_adding_puts_the_same_file_on_the_shelves_and_keeps_the_first_name_first(self):
        self.on()
        answer = self.add("kim", "One")
        self.assertEqual([b["title"] for b in answer.json["books"]], ["One"])
        [file] = (self.root / "kim" / "books").rglob("*.epub")
        self.assertEqual(file.read_bytes(), (self.root / "alex" / "books" / "One.epub").read_bytes())
        seen = self.seen_by("sam")
        self.assertEqual(list(seen), ["One"])
        self.assertEqual(seen["One"]["requested_by"], ["Alex", "Kim"])
        with self.as_("kim") as c:
            self.assertEqual(c.post(f"/api/shared/{seen['One']['id']}/add", json={}).status_code, 409)

    def test_removing_a_book_leaves_the_others_theirs(self):
        self.on()
        self.add("kim", "One")
        with self.as_("alex") as c:
            [book] = c.get("/api/library").json["books"]
            c.post(f"/api/book/{book['id']}/delete", json={})
        self.assertEqual(self.seen_by("sam")["One"]["requested_by"], ["Kim"])
        self.assertEqual(len(list((self.root / "kim" / "books").rglob("*.epub"))), 1)

    def test_a_private_book_or_series_is_nowhere_to_be_found(self):
        self.on()
        sha = self.seen_by("sam")["One"]["id"]
        self.add("kim", "One")
        for body in ({"book": True}, {"series": True}):
            with self.as_("alex") as c:
                [book] = c.get("/api/library").json["books"]
                self.assertEqual(c.post(f"/api/book/{book['id']}/private", json=body).status_code, 200)
            self.assertEqual(self.seen_by("sam")["One"]["requested_by"], ["Kim"])
            self.assertEqual(list((self.root / "shared" / "alex" / "books").iterdir()), [])
            self.assertNotIn("One", (self.root / "shared" / "alex" / "list.json").read_text())
            with self.as_("alex") as c:
                c.post(f"/api/book/{book['id']}/private", json={k: False for k in body})
            self.assertEqual(self.seen_by("sam")["One"]["requested_by"], ["Alex", "Kim"])
        with self.as_("kim") as c:
            [book] = c.get("/api/library").json["books"]
            c.post(f"/api/book/{book['id']}/delete", json={})
        with self.as_("alex") as c:
            c.post(f"/api/book/{c.get('/api/library').json['books'][0]['id']}/private", json={"book": True})
        with self.as_("sam") as c:
            self.assertEqual(c.get(f"/api/shared/{sha}/cover").status_code, 404)
            self.assertEqual(c.post(f"/api/shared/{sha}/add", json={}).status_code, 404)

    def test_marks_can_be_made_before_anything_is_shown(self):
        with self.as_("alex") as c:
            [book] = c.get("/api/library").json["books"]
            self.assertEqual((book["private"], book["private_series"]), (False, False))
            c.post(f"/api/book/{book['id']}/private", json={"series": True})
            self.assertFalse((self.root / "shared" / "alex" / "list.json").exists())
        self.on()
        self.assertEqual(list(self.seen_by("kim")), ["Two"])

    def test_a_book_can_be_private_from_the_moment_it_is_imported(self):
        self.on()
        with self.as_("alex") as c:
            (self.root / "alex" / "staging").mkdir()
            make_epub(self.root / "alex" / "staging" / "x.epub", title="Secret", author="Ann Author", identifier="urn:x")
            [item] = c.get("/api/staging").json["items"]
            with patch.object(shared, "publish", wraps=shared.publish) as published:
                self.assertTrue(c.post(f"/api/staging/{item['id']}/import", json={"private": True}).json["ok"])
                for call in published.call_args_list:
                    self.assertTrue(call.args[1]["books"])
        self.assertNotIn("Secret", self.seen_by("sam"))

    def test_turning_it_off_takes_everything_back_and_shows_nothing(self):
        self.on()
        with self.as_("sam") as c:
            self.assertEqual(c.post("/api/shared", json={"on": False}).json["books"], [])
        self.assertEqual(list(self.seen_by("kim")), ["One"])
        self.assertEqual(self.seen_by("sam"), {})
        self.assertEqual(list((self.root / "shared" / "sam" / "books").iterdir()), [])

    def test_unreadable_marks_change_nothing(self):
        self.on()
        (self.root / "alex" / "shared.json").write_text("{")
        self.add_file("alex", "New")
        with self.as_("alex") as c:
            self.assertEqual(c.get("/api/shared").status_code, 503)
            self.assertEqual(c.get("/api/library").status_code, 200)
            self.assertEqual(c.post("/api/shared", json={"on": True}).status_code, 503)
        self.assertEqual((self.root / "alex" / "shared.json").read_text(), "{")
        self.assertNotIn("New", self.seen_by("sam"))

    def test_another_copys_part_is_not_trusted(self):
        self.on()
        part = self.root / "shared" / "sam"
        secret = self.root / "kim" / "books" / "secret.epub"
        make_epub(secret, title="Kim's")
        sha = library._file_facts(secret)["sha256"]
        (part / "books" / f"{sha}.epub").symlink_to(secret)
        good = json.loads((part / "list.json").read_text())["books"][0]
        (part / "list.json").write_text(json.dumps({"books": [
            {**good, "sha256": sha, "title": "Link"}, {**good, "sha256": "../../kim/progress"}, 7, {**good, "title": ["x"]},
            {**good, "sha256": "a" * 64, "title": "Missing", "key": "k", "added_at": "soon"}]}))
        with self.as_("alex") as c:
            self.assertEqual({b["title"] for b in c.get("/api/shared").json["books"]}, {"Link", "Missing"})
            for bad in (sha, "a" * 64, ".."):
                self.assertEqual(c.post(f"/api/shared/{bad}/add", json={}).status_code, 404, bad)

    def test_a_damaged_file_never_reaches_the_shelves(self):
        self.on()
        sha = self.seen_by("kim")["One"]["id"]
        make_epub(self.root / "shared" / "alex" / "books" / f"{sha}.epub", title="Other", identifier="urn:other")
        with self.as_("kim") as c:
            self.assertEqual(c.post(f"/api/shared/{sha}/add", json={}).status_code, 500)
        self.assertEqual([p for p in (self.root / "kim" / "books").rglob("*") if p.is_file()], [])

    def test_without_the_setting_there_is_no_shared(self):
        client = app.app.test_client()
        with patch.object(app, "access", app.access_control.Access(self.root / "x", open_to_all=True)):
            self.assertFalse(client.get("/api/features").json["shared"])
            self.assertEqual(client.get("/api/shared").status_code, 404)
