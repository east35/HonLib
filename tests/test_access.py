import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import access
import app
import covers

GOOD = "correct horse"


class AccessCase(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.config = Path(self.temp.name) / "config"
        for name in ("signin_throttle", "sync_throttle"):
            p = patch.object(app, name, access.Throttle())
            p.start()
            self.addCleanup(p.stop)

    def use(self, **options):
        p = patch.object(app, "access", access.Access(self.config, **options))
        p.start()
        self.addCleanup(p.stop)
        return app.access

    def client(self):
        return app.app.test_client()

    def sign_in(self, password=GOOD, **extra):
        client = self.client()
        return client, client.post("/login", data={"password": password, **extra})


class FirstOpenTests(AccessCase):
    def test_a_new_copy_does_nothing_until_a_password_is_chosen(self):
        self.use()
        client = self.client()
        self.assertEqual(client.get("/").headers["Location"], "/login")
        for path in ("/api/library", "/api/progress", "/api/features"):
            self.assertEqual(client.get(path).status_code, 401)
        self.assertIn(b"Choose a password", client.get("/login").data)
        self.assertIn(b"at least 8", client.post("/login", data={"new": "short", "again": "short"}).data)
        self.assertIn(b"not the same", client.post("/login", data={"new": GOOD, "again": "other one"}).data)
        self.assertEqual(client.get("/api/progress").status_code, 401)

        self.assertEqual(client.post("/login", data={"new": GOOD, "again": GOOD}).status_code, 302)
        self.assertEqual(client.get("/api/progress").status_code, 200)
        self.assertNotIn(GOOD, (self.config / "access.json").read_text())

    def test_it_still_asks_after_a_restart(self):
        self.use()
        (self.config / "secret_key").write_text("x")
        self.assertTrue(self.use().needs_setup)

    def test_the_first_password_can_be_chosen_only_once(self):
        self.use()
        self.client().post("/login", data={"new": GOOD, "again": GOOD})
        late = self.client()
        late.post("/login", data={"new": "someone else", "again": "someone else"})
        self.assertEqual(late.get("/api/progress").status_code, 401)
        self.assertTrue(self.use().check("", GOOD))

    def test_a_copy_that_already_ran_stays_as_it_was(self):
        self.config.mkdir()
        (self.config / "secret_key").write_text("x")
        self.assertFalse(self.use().enabled)
        self.assertEqual(self.client().get("/api/progress").status_code, 200)

    def test_hidden_files_do_not_make_a_copy_look_used(self):
        self.config.mkdir()
        (self.config / ".DS_Store").write_text("x")
        self.assertTrue(self.use().needs_setup)

    def test_a_damaged_password_file_does_not_open_the_library(self):
        self.config.mkdir()
        for text in ("", "[]", "{}", "null"):
            (self.config / "access.json").write_text(text)
            self.use()
            self.assertEqual(self.client().get("/api/progress").status_code, 401)
            self.assertEqual(self.client().get("/login").status_code, 503)
            self.assertEqual((self.config / "access.json").read_text(), text)

    def test_running_without_a_password_is_a_choice(self):
        self.assertFalse(self.use(open_to_all=True).enabled)


class SessionTests(AccessCase):
    def test_signing_out(self):
        self.use(password=GOOD)
        client, _ = self.sign_in()
        self.assertTrue(client.get("/api/features").get_json()["signed_in"])
        client.post("/logout")
        self.assertEqual(client.get("/api/features").status_code, 401)

    def test_changing_the_password_or_name_signs_every_device_out(self):
        self.use(password=GOOD, username="reader")
        client, _ = self.sign_in(username="reader")
        self.assertEqual(client.get("/api/progress").status_code, 200)
        for changed in ({"password": "another one", "username": "reader"}, {"password": GOOD, "username": "other"}):
            self.use(**changed)
            self.assertEqual(client.get("/api/progress").status_code, 401)

    def test_changing_it_in_the_app_keeps_only_this_device(self):
        self.use()
        this = self.client()
        this.post("/login", data={"new": GOOD, "again": GOOD})
        other, _ = self.sign_in()
        self.assertEqual(other.get("/api/progress").status_code, 200)
        wrong = this.post("/password", data={"current": "nope", "new": "brand new one", "again": "brand new one"})
        self.assertIn(b"current password is wrong", wrong.data)
        this.post("/password", data={"current": GOOD, "new": "brand new one", "again": "brand new one"})
        self.assertEqual(this.get("/api/progress").status_code, 200)
        self.assertEqual(other.get("/api/progress").status_code, 401)

    def test_a_session_from_before_marks_existed_has_to_sign_in_again(self):
        self.use(password=GOOD)
        client = self.client()
        with client.session_transaction() as s:
            s["authed"] = True
        self.assertEqual(client.get("/api/progress").status_code, 401)


class ThrottleTests(AccessCase):
    def test_waits_grow_and_end(self):
        now = [1000.0]
        throttle = access.Throttle(clock=lambda: now[0])
        waits = []
        for _ in range(20):
            wait = throttle.attempt("10.0.0.1")
            if wait:
                waits.append(wait)
                now[0] += wait
        self.assertEqual(waits[:3], [6, 11, 21])
        self.assertLessEqual(max(waits), access.Throttle.LONGEST_WAIT + 1)
        self.assertEqual(throttle.attempt("10.0.0.2"), 0)
        self.assertEqual(access.Throttle.key("2001:db8:1:2:3::4"), access.Throttle.key("2001:db8:1:2:9::1"))

    def test_sign_in_says_how_long_to_wait_even_for_the_right_password(self):
        self.use(password=GOOD)
        client = self.client()
        for _ in range(access.Throttle.FREE):
            self.assertEqual(client.post("/login", data={"password": "no"}).status_code, 200)
        refused = client.post("/login", data={"password": GOOD})
        self.assertEqual(refused.status_code, 429)
        self.assertIn(b"Try again in", refused.data)
        self.assertIn("Retry-After", refused.headers)

    def guess(self, password="no", **headers):
        names = {"cf": "CF-Connecting-IP", "xff": "X-Forwarded-For"}
        return self.client().post("/login", data={"password": password},
                                  headers={names[k]: v for k, v in headers.items()}).status_code

    def test_behind_a_proxy_one_visitors_guesses_dont_make_another_wait(self):
        self.use(password=GOOD)
        with patch.object(app, "VISITOR_HEADER", "CF-Connecting-IP"):
            codes = [self.guess(cf="203.0.113.9") for _ in range(access.Throttle.FREE + 1)]
            self.assertEqual(codes, [200] * access.Throttle.FREE + [429])
            self.assertEqual(self.guess(GOOD, cf="198.51.100.7"), 302)
            self.assertEqual(self.guess(GOOD, cf="203.0.113.9"), 429)

    def test_a_visitor_cant_get_more_guesses_by_making_up_an_address(self):
        self.use(password=GOOD)
        made_up = [f"192.0.2.{n}" for n in range(access.Throttle.FREE + 1)]
        # No setting: the header is ignored.
        self.assertEqual([self.guess(cf=a) for a in made_up][-1], 429)
        # A proxy that adds to the list: only its own entry, the last, counts.
        app.signin_throttle = access.Throttle()
        with patch.object(app, "VISITOR_HEADER", "X-Forwarded-For"):
            self.assertEqual([self.guess(xff=f"{a}, 203.0.113.9") for a in made_up][-1], 429)
        # Nonsense counts as the address that connected.
        app.signin_throttle = access.Throttle()
        with patch.object(app, "VISITOR_HEADER", "CF-Connecting-IP"):
            self.assertEqual([self.guess(cf=f"nobody{n}") for n in range(len(made_up))][-1], 429)

    def test_a_right_password_clears_the_count(self):
        self.use(password=GOOD)
        for _ in range(3):
            for _ in range(access.Throttle.FREE - 1):
                self.sign_in("no")
            self.assertEqual(self.sign_in()[1].status_code, 302)

    def test_the_e_reader_sync_is_slowed_down_too(self):
        with patch.object(app, "CROSSPOINT_SYNC_USERNAME", "r"), patch.object(app, "CROSSPOINT_SYNC_PASSWORD", "p"):
            client = self.client()
            headers = {"x-auth-user": "r", "x-auth-key": "wröng"}
            codes = [client.get("/users/auth", headers=headers).status_code for _ in range(6)]
        self.assertEqual(codes, [401] * 5 + [429])


class FakeResponse:
    def __init__(self, status=200, headers=None, body=b"\xff\xd8data"):
        self.status, self.headers, self.body = status, headers or {"content-type": "image/jpeg"}, body

    def stream(self, size, decode_content):
        for i in range(0, len(self.body), size):
            yield self.body[i:i + size]

    def close(self):
        pass


class CoverTests(unittest.TestCase):
    URL = "https://covers.example/a.jpg"

    def setUp(self):
        covers.remember([self.URL])
        self.addCleanup(covers._found.clear)

    def test_only_a_cover_the_search_found_is_fetched(self):
        with patch.object(covers, "_open") as opened:
            with self.assertRaises(ValueError):
                covers.fetch("https://covers.example/other.jpg")
            self.assertEqual(app.app.test_client().get("/api/cover-proxy?url=https://x.example/").status_code, 404)
        opened.assert_not_called()

    def resolve(self, *addresses):
        return patch.object(covers.socket, "getaddrinfo", return_value=[(0, 0, 0, "", (a, 443)) for a in addresses])

    def test_private_addresses_are_refused(self):
        for address in ("192.168.1.1", "127.0.0.1", "169.254.169.254", "100.64.0.1", "::1", "fd00::1", "::ffff:10.0.0.1", "0.0.0.0"):
            with self.resolve("93.184.216.34", address), patch.object(covers.urllib3, "HTTPSConnectionPool") as pool:
                with self.assertRaises(ValueError, msg=address):
                    covers.fetch(self.URL)
                pool.assert_not_called()

    def test_a_redirect_is_checked_like_the_first_address(self):
        with self.resolve("93.184.216.34"), patch.object(covers.urllib3, "HTTPSConnectionPool") as pool:
            pool.return_value.request.return_value = FakeResponse(302, {"location": "http://192.168.1.1/x"})
            with self.assertRaises(ValueError):
                covers.fetch(self.URL)
            self.assertEqual(pool.call_count, 1)

    def test_size_and_type_limits(self):
        with patch.object(covers, "_open", return_value=FakeResponse()):
            self.assertEqual(covers.fetch(self.URL), (b"\xff\xd8data", "image/jpeg"))
        with patch.object(covers, "_open", return_value=FakeResponse(body=b"x" * (covers.MAX_BYTES + 1))):
            with self.assertRaisesRegex(ValueError, "too large"):
                covers.fetch(self.URL)
        with patch.object(covers, "_open", return_value=FakeResponse(headers={"content-type": "text/html"}, body=b"<html>")):
            with self.assertRaises(ValueError):
                covers.fetch(self.URL)


if __name__ == "__main__":
    unittest.main()
