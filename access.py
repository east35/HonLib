"""Who may open this copy of HonLib: the password, sessions and wrong guesses."""

import hashlib
import hmac
import ipaddress
import json
import os
import threading
import time
from pathlib import Path

from werkzeug.security import check_password_hash, generate_password_hash

STATE_FILE = "access.json"
MIN_PASSWORD = 8


class Access:
    """The password in force. One set in the environment always wins; otherwise
    it is the one chosen when the copy was first opened, kept only as a hash."""

    def __init__(self, config_dir, *, password="", username="", open_to_all=False):
        self.path = Path(config_dir) / STATE_FILE
        self.env_password = password
        self.env_username = username
        self.open_to_all = open_to_all
        self._lock = threading.Lock()
        self._hash = ""
        self.needs_setup = False
        self.damaged = False
        if not password and not open_to_all:
            self._load(Path(config_dir))

    def _load(self, config_dir):
        try:
            state = json.loads(self.path.read_text(encoding="utf-8"))
            self._hash = state.get("password") or ""
            self.needs_setup = state.get("setup") is True and not self._hash
            # A file that names neither can't be told from a tampered one.
            self.damaged = not self._hash and not self.needs_setup
            return
        except FileNotFoundError:
            pass
        except (OSError, ValueError, AttributeError):
            self.damaged = True
            return
        # A copy that already ran has something in its config folder, and keeps
        # working the way it did. Hidden files don't count: a folder made by a
        # file browser or by git can hold those before the first start.
        try:
            used = any(not p.name.startswith(".") for p in config_dir.iterdir())
        except FileNotFoundError:
            used = False
        if used:
            return
        self.needs_setup = True
        # Written now, because the first start itself puts files in the folder.
        try:
            self._save({"setup": True})
        except OSError:
            pass

    def _save(self, state):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_name(self.path.name + ".tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(state, f)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, self.path)

    @property
    def enabled(self):
        return bool(self.env_password or self._hash or self.needs_setup or self.damaged)

    @property
    def username(self):
        return self.env_username if self.env_password else ""

    @property
    def can_change(self):
        return bool(self._hash)

    def check(self, username, password):
        if self.env_password:
            ok = hmac.compare_digest(password.encode(), self.env_password.encode())
            if self.env_username:
                ok = hmac.compare_digest(username.encode(), self.env_username.encode()) and ok
            return ok
        return bool(self._hash) and check_password_hash(self._hash, password)

    def choose(self, password):
        """Set the first password. False when someone else just did."""
        with self._lock:
            if not self.needs_setup:
                return False
            self._set(password)
            return True

    def change(self, password):
        with self._lock:
            self._set(password)

    def _set(self, password):
        hashed = generate_password_hash(password)
        self._save({"password": hashed})
        self._hash = hashed
        self.needs_setup = False

    def session_mark(self, secret):
        """What a signed-in session carries. It changes with the user name or
        password, which is what signs every other device out."""
        current = f"{self.username}\0{self.env_password or self._hash}"
        return hmac.new(str(secret).encode(), current.encode(), hashlib.sha256).hexdigest()


class Throttle:
    """Makes repeated wrong guesses from one address wait, longer each time.

    Kept in memory: a restart forgets it, which costs a guesser nothing useful
    and lets a locked-out owner back in.
    """

    FREE = 5
    FIRST_WAIT = 5
    LONGEST_WAIT = 300
    FORGET_AFTER = 3600
    LIMIT = 5000

    def __init__(self, clock=time.monotonic):
        self._clock = clock
        self._lock = threading.Lock()
        self._tries = {}  # key -> (count, when the last one was, when the next may be)

    @staticmethod
    def key(address):
        try:
            ip = ipaddress.ip_address(address or "")
        except ValueError:
            return address or ""
        ip = getattr(ip, "ipv4_mapped", None) or ip
        # One IPv6 household or phone holds a whole /64 of addresses.
        return str(ip) if ip.version == 4 else str(ipaddress.ip_network((ip, 64), strict=False))

    def attempt(self, address):
        """Seconds to wait, or 0 to go ahead. Going ahead counts as a wrong
        guess until `passed` says otherwise, so guesses made at the same moment
        can't all slip through."""
        key, now = self.key(address), self._clock()
        with self._lock:
            count, last, until = self._tries.get(key, (0, now, 0))
            if now < until:
                return int(until - now) + 1
            if now - last > self.FORGET_AFTER:
                count = 0
            count += 1
            wait = 0 if count < self.FREE else min(self.LONGEST_WAIT, self.FIRST_WAIT * 2 ** min(count - self.FREE, 10))
            self._tries.pop(key, None)
            self._tries[key] = (count, now, now + wait)
            while len(self._tries) > self.LIMIT:
                self._tries.pop(next(iter(self._tries)))
            return 0

    def passed(self, address):
        with self._lock:
            self._tries.pop(self.key(address), None)


def reported_address(value):
    """The address in a proxy's header, or "" when it holds none. A proxy adds
    its own entry last, and only that one can't be made up by the visitor."""
    try:
        return str(ipaddress.ip_address(value.rsplit(",", 1)[-1].strip()))
    except ValueError:
        return ""


def wait_text(seconds):
    if seconds < 90:
        return f"Too many wrong passwords. Try again in {seconds} second{'' if seconds == 1 else 's'}."
    return f"Too many wrong passwords. Try again in {round(seconds / 60)} minutes."
