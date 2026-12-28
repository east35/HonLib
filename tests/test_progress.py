import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import progress


class ReadingProgressTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path_patch = patch.object(
            progress, "PROGRESS_PATH", Path(self.temp.name) / "progress.json"
        )
        self.path_patch.start()

    def tearDown(self):
        self.path_patch.stop()
        self.temp.cleanup()

    def test_each_page_write_gets_a_new_conflict_token(self):
        first = progress.update_book_progress(
            "book-1", cfi="epubcfi(/page-1)", percent=0.1
        )["entry"]
        second = progress.update_book_progress(
            "book-1", cfi="epubcfi(/page-2)", percent=0.2,
            base=first["last_opened"],
        )["entry"]

        self.assertGreater(second["last_opened"], first["last_opened"])
        self.assertEqual(second["cfi"], "epubcfi(/page-2)")

    def test_previous_page_token_cannot_overwrite_newer_page(self):
        first = progress.update_book_progress(
            "book-1", cfi="epubcfi(/page-1)", percent=0.1
        )["entry"]
        second = progress.update_book_progress(
            "book-1", cfi="epubcfi(/page-2)", percent=0.2,
            base=first["last_opened"],
        )["entry"]

        stale = progress.update_book_progress(
            "book-1", cfi="epubcfi(/page-1)", percent=0.1,
            base=first["last_opened"],
        )

        self.assertTrue(stale["stale"])
        self.assertEqual(stale["entry"], second)

    def test_legacy_second_token_compares_correctly_with_microseconds(self):
        self.assertTrue(progress._is_older(
            "2026-07-22T12:00:00Z", "2026-07-22T12:00:00.123456Z"
        ))

    # ---- not reading ----

    def test_putting_a_book_aside_keeps_its_place_and_bookmarks(self):
        read = progress.update_book_progress("book-1", cfi="epubcfi(/page-1)", percent=0.4)["entry"]
        progress.update_bookmark("book-1", cfi="epubcfi(/page-1)", add=True)
        aside = progress.set_not_reading("book-1", True)
        self.assertTrue(aside.pop("not_reading"))
        self.assertEqual(aside, read)
        self.assertEqual(len(progress.load_progress()["bookmarks"]["book-1"]), 1)
        self.assertEqual(progress.set_not_reading("book-1", False), read)

    def test_a_book_that_was_never_started_cannot_be_put_aside(self):
        self.assertIsNone(progress.set_not_reading("book-1", True))
        self.assertEqual(progress.load_progress()["books"], {})

    def test_reading_on_takes_the_book_up_again(self):
        read = progress.update_book_progress("book-1", cfi="epubcfi(/page-1)", percent=0.4)["entry"]
        progress.set_not_reading("book-1", True)
        on = progress.update_book_progress("book-1", cfi="epubcfi(/page-2)", percent=0.5, base=read["last_opened"])
        self.assertFalse(on["stale"])
        self.assertNotIn("not_reading", on["entry"])

    def test_a_page_read_before_it_was_put_aside_does_not_take_it_up_again(self):
        read = progress.update_book_progress("book-1", cfi="epubcfi(/page-1)", percent=0.4)["entry"]
        progress.set_not_reading("book-1", True)
        late = progress.update_book_progress("book-1", cfi="epubcfi(/page-2)", percent=0.5, base=read["last_opened"], age=3600)
        self.assertEqual(late["entry"]["percent"], 0.5)
        self.assertTrue(late["entry"]["not_reading"])

    # ---- taking a book up ----

    def test_a_book_taken_up_can_still_get_its_first_place(self):
        self.assertTrue(progress.take_up("book-1")["reading"])
        saved = progress.update_book_progress("book-1", cfi="epubcfi(/page-1)", percent=0.1, first=True)
        self.assertFalse(saved["stale"])
        again = progress.update_book_progress("book-1", cfi="epubcfi(/page-2)", percent=0.2, first=True)
        self.assertTrue(again["stale"], "a real place must not be replaced unseen")

    def test_taking_a_book_up_keeps_the_place_it_has(self):
        read = progress.update_book_progress("book-1", cfi="epubcfi(/page-1)", percent=0.4)["entry"]
        progress.set_not_reading("book-1", True)
        self.assertEqual(progress.take_up("book-1"), {**read, "reading": True})

    # ---- a file that can't be read ----

    def files(self, pattern):
        return sorted(Path(self.temp.name).glob(pattern))

    def test_a_damaged_file_goes_back_to_the_version_before_it(self):
        progress.update_book_progress("one", cfi="a", percent=0.4)
        progress.update_bookmark("one", cfi="b", add=True, percent=0.2)
        progress.update_book_progress("two", cfi="c", percent=0.1)
        progress.PROGRESS_PATH.write_text('{"books": {"one": {"cfi"', encoding="utf-8")

        saved = progress.update_book_progress("three", cfi="d", percent=0.3)

        self.assertFalse(saved["stale"])
        data = progress.load_progress()
        self.assertEqual(set(data["books"]), {"one", "three"})
        self.assertEqual(len(data["bookmarks"]["one"]), 1)
        self.assertEqual(self.files("progress-damaged-*.json")[0].read_text(encoding="utf-8"),
                         '{"books": {"one": {"cfi"')
        self.assertTrue(progress.recovery_notice()["restored_from"])

    def test_a_damaged_previous_version_falls_back_to_the_daily_copy(self):
        progress.update_book_progress("one", cfi="a", percent=0.4)
        progress.update_book_progress("one", cfi="b", percent=0.5)
        for name in ("progress.json", "progress-previous.json"):
            (Path(self.temp.name) / name).write_text("", encoding="utf-8")
        self.assertEqual(progress.load_progress()["books"]["one"]["cfi"], "a")

    def test_a_damaged_file_without_a_copy_is_kept_and_reported(self):
        for text in ("", "null", "[]", '{"books": []}'):
            progress.PROGRESS_PATH.write_text(text, encoding="utf-8")
            self.assertEqual(progress.load_progress(), {"books": {}, "bookmarks": {}})
        self.assertEqual(len(self.files("progress-damaged-*.json")), 4)
        self.assertIsNone(progress.recovery_notice()["restored_from"])

    def test_a_file_out_of_reach_is_never_written_over(self):
        progress.update_book_progress("one", cfi="a", percent=0.4)
        before = progress.PROGRESS_PATH.read_bytes()
        with patch.object(progress, "_parse", side_effect=PermissionError("no")):
            with self.assertRaises(progress.ProgressUnavailable):
                progress.load_progress()
            with self.assertRaises(progress.ProgressUnavailable):
                progress.update_book_progress("one", cfi="z", percent=0.0)
        self.assertEqual(progress.PROGRESS_PATH.read_bytes(), before)

    def test_only_recent_daily_copies_are_kept(self):
        folder = progress._backup_dir()
        folder.mkdir()
        for day in range(1, 29):
            (folder / f"2020-01-{day:02d}.json").write_text("{}", encoding="utf-8")
        progress.update_book_progress("one", cfi="a", percent=0.4)
        progress.update_book_progress("one", cfi="b", percent=0.5)
        self.assertEqual(len(list(folder.glob("*.json"))), progress.DAILY_BACKUPS)

    # ---- a device that doesn't know the current place ----

    def test_a_first_place_does_not_replace_one_it_never_saw(self):
        self.assertFalse(progress.update_book_progress("one", cfi="a", percent=0.4, first=True)["stale"])
        again = progress.update_book_progress("one", cfi="z", percent=0.0, first=True)
        self.assertTrue(again["stale"])
        self.assertEqual(again["entry"]["cfi"], "a")

    # ---- books whose file moves ----

    @staticmethod
    def book(book_id, key="id:one"):
        return {"id": book_id, "key": key}

    def test_places_and_bookmarks_follow_a_moved_book(self):
        progress.update_book_progress("old", cfi="a", percent=0.4)
        progress.update_bookmark("old", cfi="b", add=True)
        self.assertFalse(progress.follow_books([self.book("old")]))
        self.assertTrue(progress.follow_books([self.book("new"), self.book("other", "id:two")]))
        data = progress.load_progress()
        self.assertEqual(data["books"]["new"]["cfi"], "a")
        self.assertEqual(data["bookmarks"]["new"][0]["cfi"], "b")
        self.assertNotIn("old", data["books"])

        # A device that still has it open under its old id, twice removed.
        progress.follow_books([self.book("newest")])
        token = progress.get_book_progress("old")["last_opened"]
        self.assertFalse(progress.update_book_progress("old", cfi="c", percent=0.5, base=token)["stale"])
        self.assertEqual(set(progress.load_progress()["books"]), {"newest"})

    def test_a_missing_or_ambiguous_book_keeps_its_place_where_it_is(self):
        progress.update_book_progress("old", cfi="a", percent=0.4)
        progress.follow_books([self.book("old")])
        for books in ([], [self.book("x", "id:else")], [self.book("copy1"), self.book("copy2")]):
            self.assertFalse(progress.follow_books(books))
            self.assertEqual(progress.load_progress()["books"]["old"]["cfi"], "a")

    def test_the_newer_place_wins_when_both_have_one(self):
        progress.update_book_progress("old", cfi="a", percent=0.4)
        progress.follow_books([self.book("old")])
        progress.update_book_progress("new", cfi="later", percent=0.1)
        progress.follow_books([self.book("new")])
        self.assertEqual(progress.load_progress()["books"]["new"]["cfi"], "later")

    def test_a_new_file_at_the_old_path_is_its_own_book(self):
        progress.update_book_progress("old", cfi="a", percent=0.4)
        progress.follow_books([self.book("old")])
        progress.follow_books([self.book("new")])
        progress.follow_books([self.book("new"), self.book("old", "id:two")])
        progress.update_book_progress("old", cfi="z", percent=0.1)
        self.assertEqual(progress.get_book_progress("new")["cfi"], "a")

    # ---- places sent by the e-reader ----

    def test_a_jump_back_keeps_the_furthest_place_until_it_is_passed(self):
        progress.update_book_progress("one", cfi="far", percent=0.6)
        for percent in (0.2, 0.3, 0.1):
            entry = progress.update_book_progress("one", cfi="near", percent=percent, jumped_by="e-reader")["entry"]
        self.assertEqual((entry["replaced"]["cfi"], entry["replaced"]["percent"]), ("far", 0.6))
        self.assertIn("replaced", progress.update_book_progress("one", cfi="x", percent=0.4)["entry"])
        self.assertNotIn("replaced", progress.update_book_progress("one", cfi="x", percent=0.61)["entry"])

    def test_moving_on_or_turning_back_by_hand_offers_nothing(self):
        progress.update_book_progress("one", cfi="a", percent=0.6)
        self.assertNotIn("replaced", progress.update_book_progress("one", cfi="b", percent=0.7, jumped_by="e-reader")["entry"])
        self.assertNotIn("replaced", progress.update_book_progress("one", cfi="c", percent=0.1)["entry"])

    def test_answering_the_offer_forgets_the_replaced_place(self):
        progress.update_book_progress("one", cfi="a", percent=0.6)
        progress.update_book_progress("one", cfi="b", percent=0.1, jumped_by="e-reader")
        progress.forget_replaced("one")
        self.assertNotIn("replaced", progress.get_book_progress("one"))


    # ---- places that waited on a device ----

    def place(self, book="one"):
        return progress.get_book_progress(book)

    def read_ago(self, seconds, **fields):
        """Pretend the place on record arrived `seconds` ago."""
        data = progress.load_progress()
        when = progress.datetime.now(progress.timezone.utc) - progress.timedelta(seconds=seconds)
        data["books"]["one"].update(last_opened=when.isoformat().replace("+00:00", "Z"), **fields)
        progress.save_progress(data)

    def test_a_waiting_place_wins_when_read_later_and_further_on(self):
        base = progress.update_book_progress("one", cfi="a", percent=0.1)["entry"]["last_opened"]
        progress.update_book_progress("one", cfi="phone", percent=0.5)
        self.read_ago(3600)
        base = "2020-01-01T00:00:00Z"
        late = progress.update_book_progress("one", cfi="earlier", percent=0.2, base=base, age=7200)
        self.assertTrue(late["stale"])
        self.assertEqual(self.place()["cfi"], "phone")
        # Read later, but on a device that was left behind.
        behind = progress.update_book_progress("one", cfi="behind", percent=0.49, base=base, age=60)
        self.assertTrue(behind["stale"])
        self.assertEqual(self.place()["cfi"], "phone")
        self.assertNotIn("replaced", self.place())
        won = progress.update_book_progress("one", cfi="later", percent=0.51, base=base, age=60)
        self.assertFalse(won["stale"])
        self.assertEqual(self.place()["cfi"], "later")

    def test_a_waiting_place_for_a_book_without_one_is_saved(self):
        saved = progress.update_book_progress("one", cfi="a", percent=0.2, first=True, age=60)
        self.assertFalse(saved["stale"])
        self.assertEqual(self.place()["cfi"], "a")

    def test_a_waiting_place_that_loses_is_kept_when_it_was_further_on(self):
        progress.update_book_progress("one", cfi="phone", percent=0.3)
        late = progress.update_book_progress("one", cfi="far", percent=0.6, first=True, age=7200)
        self.assertTrue(late["stale"])
        self.assertEqual((self.place()["cfi"], self.place()["replaced"]["cfi"]), ("phone", "far"))

    def test_when_a_place_was_read_counts_and_not_when_it_arrived(self):
        progress.update_book_progress("one", cfi="old", percent=0.1)
        self.read_ago(9000)
        old = "2020-01-01T00:00:00Z"
        # Read two hours ago, and sent only now ...
        progress.update_book_progress("one", cfi="reader", percent=0.2, base=old, age=7200)
        # ... so one read an hour ago on another device is still the later one.
        self.assertFalse(progress.update_book_progress("one", cfi="tablet", percent=0.3, base=old, age=3600)["stale"])
        self.assertEqual(self.place()["cfi"], "tablet")
        progress.update_book_progress("one", cfi="now", percent=0.4)
        self.assertNotIn("read_at", self.place())

    def test_without_an_age_an_old_token_is_refused_as_before(self):
        progress.update_book_progress("one", cfi="phone", percent=0.5)
        before = self.place()
        for unknown in (None, -5, "soon", float("nan"), 1e300):
            self.assertTrue(progress.update_book_progress(
                "one", cfi="x", percent=0.1, base="2020-01-01T00:00:00Z", age=unknown)["stale"], unknown)
        self.assertEqual(self.place(), before)

    def test_sending_the_same_save_twice_changes_nothing(self):
        base = progress.update_book_progress("one", cfi="a", percent=0.1)["entry"]["last_opened"]
        first = progress.update_book_progress("one", cfi="b", percent=0.2, base=base)
        again = progress.update_book_progress("one", cfi="b", percent=0.2, base=base, age=30)
        self.assertEqual(again, first)

if __name__ == "__main__":
    unittest.main()
