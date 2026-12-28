import json
import os
import sys
import tempfile
import unittest
import zipfile
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch

import app
import club
import journal
import library
import progress

sys.path.insert(0, str(Path(__file__).resolve().parent / "fixtures"))
from make_split_chapter_epub import make_epub  # noqa: E402
from tests.test_journal import passage  # noqa: E402

# The fixture's spine is one, two, two-continued, three; its contents list
# One, Two and Three. CFIs name a spine file by step 2 * (index + 1).
CFI_ONE, CFI_TWO, CFI_TWO_CONT, CFI_THREE = (f"epubcfi(/6/{2 * (i + 1)}!/4/2)" for i in range(4))


class ChapterTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / "book.epub"
        make_epub(self.path)

    def tearDown(self):
        self.temp.cleanup()

    def test_chapters_come_from_the_contents_list(self):
        chapters = library.book_chapters(self.path)["chapters"]
        self.assertEqual([c["label"] for c in chapters], ["One", "Two", "Three"])

    def test_a_split_chapter_stays_one_chapter(self):
        self.assertEqual(library.position_chapter(self.path, CFI_TWO), 1)
        self.assertEqual(library.position_chapter(self.path, CFI_TWO_CONT), 1)
        self.assertEqual(library.position_chapter(self.path, CFI_THREE), 2)

    def test_percent_is_used_when_there_is_no_cfi(self):
        self.assertEqual(library.position_chapter(self.path, "", 0.0), 0)
        self.assertEqual(library.position_chapter(self.path, "", 0.99), 2)

    def test_club_tag_survives_a_metadata_edit(self):
        library.write_club_id(self.path, "a" * 32)
        library.write_book_metadata(self.path, title="Renamed", series="Saga", series_index="2")
        self.assertEqual(library.read_club_id(self.path), "a" * 32)
        self.assertEqual(library.read_book_metadata(self.path)["title"], "Renamed")

    def test_club_tag_leaves_the_rest_of_the_metadata_alone(self):
        make_epub(self.path, series="Saga", series_index="2")
        library.write_club_id(self.path, "b" * 32)
        library.write_club_id(self.path, "c" * 32)
        meta = library.read_book_metadata(self.path)
        self.assertEqual((meta["series"], meta["series_index"], meta["club_id"]), ("Saga", "2", "c" * 32))

    def test_untagged_book_has_no_club_id(self):
        self.assertIsNone(library.read_club_id(self.path))


class ClubTestCase(unittest.TestCase):
    """Two instances, simulated in one process by switching who 'we' are."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.club_dir = self.root / "club"
        self.dirs = {}
        for member in ("alex", "sam"):
            base = self.root / member
            self.dirs[member] = {"books": base / "books", "staging": base / "staging", "progress": base / "progress.json"}
            self.dirs[member]["books"].mkdir(parents=True)
            self.dirs[member]["staging"].mkdir(parents=True)
        self.club_patch = patch.object(club, "CLUB_DIR", self.club_dir)
        self.club_patch.start()
        self.client = app.app.test_client()
        # Both instances have started once, which is what registers them.
        for member in ("alex", "sam"):
            with self.as_member(member):
                app._club_publish()

    def tearDown(self):
        self.club_patch.stop()
        library.refresh_library(self.root)
        self.temp.cleanup()

    @contextmanager
    def as_member(self, member):
        d = self.dirs[member]
        patches = (
            patch.object(club, "MEMBER", member),
            patch.object(app, "LIBRARY_FOLDER", str(d["books"])),
            patch.object(app, "STAGING_FOLDER", str(d["staging"])),
            patch.object(app, "CONFIG_DIR", d["books"].parent),
            patch.object(progress, "PROGRESS_PATH", d["progress"]),
        )
        for p in patches:
            p.start()
        library.refresh_library(d["books"])
        try:
            yield d
        finally:
            for p in reversed(patches):
                p.stop()

    def stage(self, member, name="download.epub", **kwargs):
        path = self.dirs[member]["staging"] / name
        make_epub(path, **kwargs)
        return path

    def import_staged(self, filename, **extra):
        return self.client.post(
            "/api/staging/x/import",
            json={"filename": filename, "title": "Saga One", "series": "Saga", "series_index": "1", **extra},
        )

    def join(self, status=200):
        [offer] = self.client.get("/api/club").get_json()["offers"]
        res = self.client.post(f"/api/club/{offer['club_id']}/join", json={})
        self.assertEqual(res.status_code, status, res.get_json())
        return res

    def add_member(self, member):
        base = self.root / member
        self.dirs[member] = {"books": base / "books", "staging": base / "staging", "progress": base / "progress.json"}
        self.dirs[member]["books"].mkdir(parents=True)
        self.dirs[member]["staging"].mkdir(parents=True)
        with self.as_member(member):
            app._club_publish()

    def invite(self, member, picked, status=200):
        res = self.client.post(f"/api/book/{self.library_book(member)['id']}/club", json={"members": picked})
        self.assertEqual(res.status_code, status, res.get_json())
        return res

    def offers(self, member):
        with self.as_member(member):
            return self.client.get("/api/club").get_json()["offers"]

    def library_book(self, member):
        books = library.refresh_library(self.dirs[member]["books"])
        self.assertEqual(len(books), 1)
        return books[0]



class TwoMemberTests(ClubTestCase):
    def test_joining_a_club_book_gives_the_identical_file(self):
        self.stage("alex")
        with self.as_member("alex"):
            res = self.import_staged("download.epub", book_club=["sam"])
            self.assertEqual(res.status_code, 200, res.get_json())
            self.assertEqual(res.get_json()["asked"], ["Sam"])
            mine = self.library_book("alex")
        with self.as_member("sam"):
            self.assertEqual(self.client.get("/api/library").get_json()["books"], [], "nothing arrives without joining")
            self.join()
            hers = self.library_book("sam")
        self.assertTrue(mine["club_id"])
        self.assertEqual(mine["club_id"], hers["club_id"])
        self.assertEqual(mine["title"], "Saga One")
        alex_file = library.resolve_book_path(self.dirs["alex"]["books"], mine["path"]).read_bytes()
        sam_file = library.resolve_book_path(self.dirs["sam"]["books"], hers["path"]).read_bytes()
        self.assertEqual(alex_file, sam_file)

    def test_plain_import_is_not_shared(self):
        self.stage("alex")
        with self.as_member("alex"):
            res = self.import_staged("download.epub")
            self.assertEqual(res.get_json()["asked"], [])
            self.assertIsNone(self.library_book("alex")["club_id"])
        self.assertFalse((self.club_dir / "books").exists())

    def test_book_club_import_needs_a_partner(self):
        (self.club_dir / "progress" / "sam.json").unlink()
        path = self.stage("alex")
        with self.as_member("alex"):
            res = self.import_staged("download.epub", book_club=["sam"])
        self.assertEqual(res.status_code, 400)
        self.assertTrue(path.exists(), "a refused import must leave the book in staging")

    def test_a_partner_who_lost_their_copy_can_join_again(self):
        self.stage("alex")
        with self.as_member("alex"):
            self.import_staged("download.epub", book_club=["sam"])
        with self.as_member("sam"):
            self.join()
            self.client.post(f"/api/book/{self.library_book('sam')['id']}/delete", json={})
        with self.as_member("alex"):
            mine = self.library_book("alex")
            state = self.client.get("/api/club").get_json()
            self.assertNotIn(mine["club_id"], state["clubs"][0]["members"]["sam"]["books"])
        with self.as_member("sam"):
            self.join()
            self.assertEqual(self.library_book("sam")["club_id"], mine["club_id"])

    def test_every_member_can_write_in_the_shared_folders(self):
        self.stage("alex")
        with self.as_member("alex"):
            self.import_staged("download.epub", book_club=["sam"])
            club.publish_journal([], [])
            club._write_json(self.club_dir / "journals" / "alex.json", {})
            for folder in (self.club_dir, self.club_dir / "progress", self.club_dir / "journals", self.club_dir / "books"):
                self.assertEqual(folder.stat().st_mode & 0o777, 0o777, folder)

    def test_a_book_an_older_copy_delivers_becomes_an_offer(self):
        path = self.club_dir / "inbox" / "sam" / f"{'d' * 32}.epub"
        make_epub(path, title="Old way")
        library.write_club_id(path, "d" * 32)
        with self.as_member("sam"):
            app._club_publish()
        self.assertFalse(path.exists())

    def test_a_latecomer_is_asked_once_invited(self):
        self.stage("alex")
        with self.as_member("alex"):
            self.assertEqual(self.import_staged("download.epub", book_club=["sam"]).get_json()["asked"], ["Sam"])
        with self.as_member("sam"):
            self.join()
            self.assertEqual(self.client.get("/api/club").get_json()["offers"], [])
        self.add_member("kim")
        with self.as_member("kim"):
            self.assertEqual(self.client.get("/api/club").get_json()["offers"], [])
        with self.as_member("alex"):
            self.invite("alex", ["kim"])
        with self.as_member("kim"):
            [offer] = self.client.get("/api/club").get_json()["offers"]
            self.assertEqual((offer["readers"], offer["have"], offer["title"]), (["Alex", "Sam"], False, "Saga One"))
            self.join()
            [saga] = self.client.get("/api/club").get_json()["clubs"]
            self.assertTrue(all(m["books"] for m in saga["members"].values()))

    def test_not_now_silences_the_notice_and_keeps_the_offer(self):
        self.stage("alex")
        with self.as_member("alex"):
            self.import_staged("download.epub", book_club=["sam"])
        with self.as_member("sam"):
            [offer] = self.client.get("/api/club").get_json()["offers"]
            self.assertFalse(offer["later"])
            self.client.post(f"/api/club/{offer['club_id']}/later", json={})
            self.assertTrue(self.client.get("/api/club").get_json()["offers"][0]["later"])
            self.join()

    def test_a_book_nobody_reads_any_more_is_not_offered_or_kept(self):
        self.stage("alex")
        with self.as_member("alex"):
            self.import_staged("download.epub", book_club=["sam"])
            self.client.post(f"/api/book/{self.library_book('alex')['id']}/delete", json={})
        with self.as_member("sam"):
            self.assertEqual(self.client.get("/api/club").get_json()["offers"], [])
        self.assertEqual(list((self.club_dir / "books").iterdir()), [])

    def test_a_bad_club_name_or_a_link_joins_nothing(self):
        self.stage("alex")
        with self.as_member("alex"):
            self.import_staged("download.epub", book_club=["sam"])
        [file] = (self.club_dir / "books").iterdir()
        real = file.rename(self.root / "elsewhere.epub")
        file.symlink_to(real)
        with self.as_member("sam"):
            for bad in (file.stem, "x", ".."):
                self.assertEqual(self.client.post(f"/api/club/{bad}/join", json={}).status_code, 404, bad)
            self.assertEqual(library.refresh_library(self.dirs["sam"]["books"]), [])

    def test_both_places_are_shared(self):
        self.stage("alex")
        with self.as_member("alex"):
            self.import_staged("download.epub", book_club=["sam"])
            mine = self.library_book("alex")
            self.client.post("/api/progress", json={"book_id": mine["id"], "cfi": CFI_THREE, "percent": 0.8})
        with self.as_member("sam"):
            self.join()
            hers = self.library_book("sam")
            self.client.post("/api/progress", json={"book_id": hers["id"], "cfi": CFI_ONE, "percent": 0.1})
            state = self.client.get("/api/club").get_json()
        self.assertEqual(state["me"], "sam")
        self.assertEqual(state["local"], {hers["club_id"]: hers["id"]})
        [saga] = state["clubs"]
        self.assertEqual(saga["name"], "Saga")
        self.assertEqual(saga["members"]["alex"]["books"][mine["club_id"]]["chapter_label"], "Three")
        self.assertEqual(saga["members"]["sam"]["books"][hers["club_id"]]["chapter_label"], "One")
        self.assertEqual(saga["members"]["alex"]["position"], 2)
        self.assertEqual(saga["members"]["sam"]["position"], 0)

    def test_reader_positions_share_only_the_other_members_exact_place_in_this_book(self):
        self.stage("alex")
        with self.as_member("alex"):
            self.import_staged("download.epub", book_club=["sam"])
            mine = self.library_book("alex")
            self.client.post("/api/progress", json={"book_id": mine["id"], "cfi": CFI_THREE, "percent": 0.8})
        with self.as_member("sam") as paths:
            self.join()
            hers = self.library_book("sam")
            self.client.post("/api/progress", json={"book_id": hers["id"], "cfi": CFI_ONE, "percent": 0.1})
            url = f"/api/book/{hers['id']}/club/positions"
            self.assertEqual(self.client.get(url).get_json(), {"positions": [{"name": "Alex", "cfi": CFI_THREE}]})

            make_epub(paths["books"] / "private.epub", identifier="urn:private")
            private = next(b for b in library.refresh_library(paths["books"]) if not b["club_id"])
            self.assertEqual(self.client.get(f"/api/book/{private['id']}/club/positions").get_json(), {"positions": []})
        with self.as_member("alex"):
            self.client.post("/api/progress/reset", json={"book_id": mine["id"]})
        with self.as_member("sam"):
            self.assertEqual(self.client.get(url).get_json(), {"positions": []})
        with self.as_member("alex"):
            self.client.post("/api/progress", json={"book_id": mine["id"], "percent": 0.5})
        with self.as_member("sam"):
            self.assertEqual(self.client.get(url).get_json(), {"positions": []})

    def test_positions_compare_across_books_of_a_series(self):
        self.stage("alex", "one.epub", identifier="urn:saga:1")
        self.stage("alex", "two.epub", identifier="urn:saga:2")
        with self.as_member("alex"):
            self.import_staged("one.epub", book_club=["sam"])
            self.client.post("/api/staging/x/import", json={"filename": "two.epub", "title": "Saga Two", "series": "Saga", "series_index": "2", "book_club": ["sam"]})
            books = {b["title"]: b for b in library.refresh_library(self.dirs["alex"]["books"])}
            self.client.post("/api/progress", json={"book_id": books["Saga One"]["id"], "cfi": CFI_THREE, "percent": 1.0})
            self.client.post("/api/progress", json={"book_id": books["Saga Two"]["id"], "cfi": CFI_TWO, "percent": 0.4})
        with self.as_member("sam"):
            for offer in self.client.get("/api/club").get_json()["offers"]:
                self.client.post(f"/api/club/{offer['club_id']}/join", json={})
            [saga] = self.client.get("/api/club").get_json()["clubs"]
        self.assertEqual([b["title"] for b in saga["books"]], ["Saga One", "Saga Two"])
        # All three chapters of book one, then chapter Two (index 1) of book two.
        self.assertEqual(saga["members"]["alex"]["position"], 4)
        self.assertIsNone(saga["members"]["sam"]["position"])


class InvitationTests(ClubTestCase):
    """Alex reads a book and picks who else does, out of Sam and Kim."""

    def setUp(self):
        super().setUp()
        self.add_member("kim")
        self.stage("alex")
        with self.as_member("alex"):
            res = self.import_staged("download.epub", book_club=["sam"])
            self.assertEqual(res.get_json()["asked"], ["Sam"])
            self.club_id = self.library_book("alex")["club_id"]

    def test_only_those_picked_see_the_book(self):
        [offer] = self.offers("sam")
        self.assertEqual((offer["club_id"], offer["readers"]), (self.club_id, ["Alex"]))
        with self.as_member("kim"):
            state = self.client.get("/api/club").get_json()
            self.assertEqual((state["offers"], state["clubs"]), ([], []))
            self.assertEqual(self.client.get(f"/api/club/{self.club_id}/cover").status_code, 404)
            for action in ("join", "later"):
                self.assertEqual(self.client.post(f"/api/club/{self.club_id}/{action}", json={}).status_code, 404)
            self.assertEqual(library.refresh_library(self.dirs["kim"]["books"]), [])

    def test_accepting_puts_the_book_in_progress(self):
        with self.as_member("sam"):
            self.join()
            [book] = self.client.get("/api/library").get_json()["books"]
            self.assertEqual((book["reading"], book["percent"]), (True, 0.0))
            self.assertIsNone(self.client.get("/api/club").get_json()["clubs"][0]["members"]["sam"]["current"], "nothing read yet")
            self.client.post("/api/progress/reset", json={"book_id": book["id"]})
            self.assertFalse(self.client.get("/api/library").get_json()["books"][0]["reading"])

    def test_someone_has_to_be_picked(self):
        self.stage("alex", "other.epub", identifier="urn:other")
        with self.as_member("alex"):
            for bad in (True, "sam", ["alex"], ["nobody"], ["sam", 1]):
                res = self.client.post("/api/staging/x/import", json={"filename": "other.epub", "title": "Other", "book_club": bad})
                self.assertEqual(res.status_code, 400, bad)
            self.client.post("/api/staging/x/import", json={"filename": "other.epub", "title": "Other"})
            other = next(b for b in library.refresh_library(self.dirs["alex"]["books"]) if b["title"] == "Other")
            for bad in ({}, {"members": []}, {"members": ["alex"]}, {"members": "sam"}):
                self.assertEqual(self.client.post(f"/api/book/{other['id']}/club", json=bad).status_code, 400, bad)
            self.assertIsNone(library.find_book_by_id(self.dirs["alex"]["books"], other["id"])["club_id"])

    def test_an_invitation_can_be_taken_back_until_it_is_answered(self):
        with self.as_member("alex"):
            self.invite("alex", ["kim"])
            [saga] = self.client.get("/api/club").get_json()["clubs"]
            self.assertEqual(saga["books"][0]["invited"], ["kim"])
        self.assertEqual(self.offers("sam"), [])
        with self.as_member("sam"):
            self.assertEqual(self.client.post(f"/api/club/{self.club_id}/join", json={}).status_code, 404)
        with self.as_member("kim"):
            self.join()
        with self.as_member("alex"):
            self.invite("alex", [])
            [saga] = self.client.get("/api/club").get_json()["clubs"]
            self.assertIn(self.club_id, saga["members"]["kim"]["books"], "someone who joined was sent away")
            self.assertEqual(saga["books"][0]["invited"], [])

    def test_someone_invited_cannot_invite_others(self):
        with self.as_member("sam"):
            self.join()
            self.assertFalse(self.client.get("/api/club").get_json()["clubs"][0]["books"][0]["may_invite"])
            self.invite("sam", ["kim"], status=403)
        self.assertEqual(self.offers("kim"), [])

    def test_when_the_inviter_leaves_the_others_go_on_and_can_invite(self):
        with self.as_member("sam"):
            self.join()
        with self.as_member("alex"):
            self.client.post(f"/api/book/{self.library_book('alex')['id']}/club/leave", json={})
        self.assertEqual(len(self.offers("alex")), 1, "whoever left can come back")
        with self.as_member("sam"):
            self.invite("sam", ["kim"])
        self.assertEqual(len(self.offers("kim")), 1)
        self.assertEqual(self.offers("alex"), [], "Sam chooses now, and didn't pick Alex")

    def test_a_club_from_before_invitations_goes_on_and_asks_nobody_unpicked(self):
        with self.as_member("sam"):
            self.join()
        (self.club_dir / "invites" / "alex.json").unlink()
        self.assertEqual(self.offers("kim"), [])
        with self.as_member("sam"):
            [saga] = self.client.get("/api/club").get_json()["clubs"]
            self.assertIn(self.club_id, saga["members"]["alex"]["books"])
            self.invite("sam", ["kim"])
        self.assertEqual(len(self.offers("kim")), 1)

    def test_picking_someone_outside_the_club_starts_another(self):
        make_epub(self.dirs["sam"]["books"] / "Mine.epub", title="Saga One")
        with self.as_member("sam"):
            self.assertTrue(self.client.get("/api/club").get_json()["offers"][0]["have"])
            self.invite("sam", ["kim"])
            self.assertNotEqual(self.library_book("sam")["club_id"], self.club_id)
        [offer] = self.offers("kim")
        self.assertEqual(offer["readers"], ["Sam"])

    def test_the_others_see_that_a_book_was_put_aside(self):
        with self.as_member("alex"):
            book_id = self.library_book("alex")["id"]
            self.client.post("/api/progress", json={"book_id": book_id, "cfi": CFI_TWO, "percent": 0.4})
            res = self.client.post("/api/progress/not-reading", json={"book_id": book_id, "not_reading": True})
            self.assertEqual(res.status_code, 200, res.get_json())
            [book] = self.client.get("/api/library").get_json()["books"]
            self.assertEqual((book["not_reading"], book["percent"]), (True, 0.4))
        with self.as_member("sam"):
            self.join()
            entry = self.client.get("/api/club").get_json()["clubs"][0]["members"]["alex"]["books"][self.club_id]
        self.assertEqual((entry["not_reading"], entry["cfi"], entry["percent"]), (True, CFI_TWO, 0.4))


class ExistingBookTests(ClubTestCase):
    """Adding a book that is already on the shelf to the club."""

    def shelve(self, member, relpath, **kwargs):
        path = self.dirs[member]["books"] / relpath
        make_epub(path, **kwargs)
        return path

    def test_a_shelved_book_is_tagged_in_place_and_shared(self):
        mine_path = self.shelve("alex", "Saga/01 - Saga One.epub", title="Saga One", series="Saga", series_index="1")
        with self.as_member("alex"):
            mine = self.library_book("alex")
            self.client.post("/api/progress", json={"book_id": mine["id"], "cfi": CFI_TWO, "percent": 0.4})
            res = self.client.post(f"/api/book/{mine['id']}/club", json={"members": ["sam"]})
            self.assertEqual(res.status_code, 200, res.get_json())
            self.assertEqual(res.get_json()["asked"], ["Sam"])
            tagged = self.library_book("alex")
        # Same file, same id, same saved place: only the OPF gained a tag.
        self.assertEqual(tagged["id"], mine["id"])
        self.assertTrue(tagged["club_id"])
        self.assertEqual(progress_entry(self.dirs["alex"]["progress"], mine["id"])["cfi"], CFI_TWO)
        with self.as_member("sam"):
            self.join()
            hers = self.library_book("sam")
        self.assertEqual(hers["club_id"], tagged["club_id"])
        self.assertEqual(
            library.resolve_book_path(self.dirs["sam"]["books"], hers["path"]).read_bytes(),
            mine_path.read_bytes(),
        )

    def both_own(self, **theirs):
        self.shelve("alex", "Saga/01 - Saga One.epub", title="Saga One", series="Saga", series_index="1")
        path = self.shelve("sam", "Elsewhere/Mine.epub", **{"title": "Saga One", **theirs})
        os.utime(path, (1_600_000_000, 1_600_000_000))
        with self.as_member("alex"):
            self.client.post(f"/api/book/{self.library_book('alex')['id']}/club", json={"members": ["sam"]})
        return path

    def test_a_copy_they_already_have_joins_with_its_place_and_highlights(self):
        path = self.both_own()
        store = journal.JournalStore(self.root / "sam" / "journal", self.root / "sam" / "index.db")
        with self.as_member("sam"), patch.object(journal, "store", store):
            before = self.library_book("sam")
            self.client.post("/api/progress", json={"book_id": before["id"], "cfi": CFI_TWO, "percent": 0.4})
            self.client.post("/api/bookmarks", json={"book_id": before["id"], "cfi": CFI_ONE, "percent": 0.1, "label": "Here"})
            saved = self.dirs["sam"]["progress"].read_bytes()
            with zipfile.ZipFile(path) as zf:
                pages = {n: zf.read(n) for n in zf.namelist() if not n.endswith(".opf")}
            mark = passage(source={"book_key": before["key"], "book_id": before["id"], "cfi": CFI_ONE, "percent": 0.1})
            self.assertEqual(self.client.post(f"/api/journal/passages/{mark['id']}", json=mark).status_code, 200)
            self.assertEqual(app._club_journal_state()["own"], {}, "a highlight showed before joining")
            [offer] = self.client.get("/api/club").get_json()["offers"]
            self.assertTrue(offer["have"])
            self.assertIsNone(self.library_book("sam")["club_id"], "nothing changes before joining")
            self.join()
            after = self.library_book("sam")
            self.assertEqual({**after, "club_id": None}, {**before, **{k: after[k] for k in ("size", "sha256") if k in after}})
            self.assertEqual(after["club_id"], offer["club_id"])
            now = json.loads(self.dirs["sam"]["progress"].read_text())
            was = json.loads(saved)
            was["books"][before["id"]]["reading"] = True
            self.assertEqual((now["books"], now["bookmarks"]), (was["books"], was["bookmarks"]))
            with zipfile.ZipFile(path) as zf:
                self.assertEqual({n: zf.read(n) for n in zf.namelist() if not n.endswith(".opf")}, pages)
            [saga] = self.client.get("/api/club").get_json()["clubs"]
            self.assertEqual(app._club_journal_state()["own"], {mark["id"]: after["club_id"]})
            self.assertEqual([p["id"] for p in store.all("passages")], [mark["id"]])
            self.assertEqual(saga["members"]["sam"]["books"][after["club_id"]]["cfi"], CFI_TWO)

            # Leaving stops the sharing and takes nothing from the reader.
            state = self.dirs["sam"]["progress"].read_text()
            self.assertEqual(self.client.post(f"/api/book/{after['id']}/club/leave", json={}).status_code, 200)
            left = self.library_book("sam")
            self.assertEqual((left["id"], left["club_id"], left["added_at"]), (before["id"], None, before["added_at"]))
            self.assertEqual({k: json.loads(self.dirs["sam"]["progress"].read_text())[k] for k in ("books", "bookmarks")},
                             {k: json.loads(state)[k] for k in ("books", "bookmarks")})
            self.assertEqual([p["id"] for p in store.all("passages")], [mark["id"]])
            with zipfile.ZipFile(path) as zf:
                self.assertEqual({n: zf.read(n) for n in zf.namelist() if not n.endswith(".opf")}, pages)
            self.assertEqual(json.loads((self.club_dir / "journals" / "sam.json").read_text()), {})
            self.assertEqual(json.loads((self.club_dir / "progress" / "sam.json").read_text())["books"], {})
            [again] = self.client.get("/api/club").get_json()["offers"]
            self.assertTrue(again["later"], "leaving must not bring the notice back")
            self.join()
            self.assertEqual(self.library_book("sam")["club_id"], after["club_id"])

    def test_marking_a_book_others_already_read_joins_them(self):
        self.both_own()
        with self.as_member("sam"):
            hers = self.library_book("sam")
            self.join()
            club_id = self.library_book("sam")["club_id"]
            self.client.post(f"/api/book/{hers['id']}/club/leave", json={})
            self.client.post(f"/api/book/{hers['id']}/club", json={"members": ["alex"]})
            self.assertEqual(self.library_book("sam")["club_id"], club_id)
            self.client.post(f"/api/book/{hers['id']}/delete", json={})
            self.stage("sam", title="Saga One")
            self.assertEqual(self.import_staged("download.epub", book_club=["alex"]).status_code, 200)
            self.assertEqual(self.library_book("sam")["club_id"], club_id)
        self.assertEqual(len(list((self.club_dir / "books").iterdir())), 1)

    def test_a_different_edition_starts_a_club_of_its_own(self):
        rewrite_page(self.both_own())
        with self.as_member("sam"):
            [offer] = self.client.get("/api/club").get_json()["offers"]
            self.client.post(f"/api/book/{self.library_book('sam')['id']}/club", json={"members": ["alex"]})
            self.assertNotEqual(self.library_book("sam")["club_id"], offer["club_id"])

    def test_leaving_before_anyone_joined_takes_the_request_back(self):
        self.both_own()
        with self.as_member("alex"):
            self.client.post(f"/api/book/{self.library_book('alex')['id']}/club/leave", json={})
            self.assertIsNone(self.library_book("alex")["club_id"])
        with self.as_member("sam"):
            self.assertEqual(self.client.get("/api/club").get_json()["offers"], [])
        self.assertEqual(list((self.club_dir / "books").iterdir()), [])

    def test_a_different_edition_does_not_join_and_stays_untouched(self):
        path = self.both_own()
        rewrite_page(path)
        before = path.read_bytes()
        with self.as_member("sam"):
            self.assertIn("different edition", self.join(409).get_json()["error"])
            self.library_book("sam")
        self.assertEqual(path.read_bytes(), before)

    def test_of_two_copies_the_one_read_last_joins(self):
        self.both_own()
        self.shelve("sam", "Another.epub", title="Saga One")
        with self.as_member("sam") as d:
            books = {b["path"]: b for b in library.refresh_library(d["books"])}
            self.client.post("/api/progress", json={"book_id": books["Another.epub"]["id"], "cfi": CFI_TWO, "percent": 0.4})
            self.join()
            tagged = [b["path"] for b in library.refresh_library(d["books"]) if b["club_id"]]
        self.assertEqual(tagged, ["Another.epub"])

    def test_adding_needs_json(self):
        self.shelve("alex", "Saga/One.epub")
        with self.as_member("alex"):
            res = self.client.post(f"/api/book/{self.library_book('alex')['id']}/club", data="")
        self.assertEqual(res.status_code, 415)


def rewrite_page(path):
    with zipfile.ZipFile(path) as zf:
        files = {n: zf.read(n) for n in zf.namelist()}
    page = next(n for n in files if n.endswith("html") and b"<p" in files[n])
    files[page] = files[page].replace(b"<p", b"<p>New</p><p", 1)
    with zipfile.ZipFile(path, "w") as zf:
        for name, data in files.items():
            zf.writestr(name, data)


def progress_entry(path, book_id):
    import json
    return json.loads(Path(path).read_text())["books"][book_id]


class DisabledTests(unittest.TestCase):
    def test_club_is_off_without_configuration(self):
        with patch.object(club, "CLUB_DIR", None):
            self.assertEqual(app.app.test_client().get("/api/club").get_json(), {"enabled": False})


if __name__ == "__main__":
    unittest.main()
