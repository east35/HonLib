import errno
import hashlib
import hmac
import json
import mimetypes
import os
import re
import secrets
import shutil
import threading
import time
import unicodedata
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from urllib.parse import quote, urlsplit

import requests
from flask import Flask, abort, jsonify, redirect, render_template_string, request, send_file, send_from_directory, session

import access as access_control
import club
import covers
import journal
import library
import opds
import progress
import shared
import shelving
import crosspoint_sync
from shelving import folder_key as _folder_key, library_dir_for as _library_dir_for, safe_name as _safe_name
import web_bundle

IRC_CLIENT_METHODS = ("status", "search", "download", "start_background")


def _valid_irc_plugin(module):
    client = getattr(module, "client", None)
    return client is not None and all(
        callable(getattr(client, method, None))
        for method in IRC_CLIENT_METHODS
    )


try:
    from acquisition import irc as _irc  # optional submodule at acquisition/irc/
except ImportError:
    _irc = None

# Installed is not enough: the plugin opens a connection of its own as soon as it
# starts, so it also has to be turned on.
HAS_IRC = os.environ.get("EBOOK_LIB_IRC") == "1" and _valid_irc_plugin(_irc)
irc = _irc if HAS_IRC else None

APP_DIR = Path(__file__).resolve().parent
STATIC_DIR = APP_DIR / "static"

mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("application/epub+zip", ".epub")

CONFIG_DIR = Path(os.environ.get("EBOOK_LIB_CONFIG_DIR") or Path.home() / ".ebook-library-config")
LIBRARY_FOLDER = os.environ.get("EBOOK_LIB_FOLDER") or str(Path.home() / "Books" / "ebooks-dl")
STAGING_FOLDER = os.environ.get("EBOOK_LIB_STAGING") or str(Path.home() / "Books" / "staging")
CONTAINER_MODE = os.environ.get("EBOOK_LIB_CONTAINER") == "1"
# A copy for trying things out. It says so on every answer, the sign-in page
# included, so that an app can tell before it sends anything. The test app talks
# only to a test copy and the ordinary app never to one, which keeps places read
# during a test out of a real library.
TEST_COPY = os.environ.get("EBOOK_LIB_TEST_COPY") == "1"
TEST_HEADER = "X-HonLib-Test"
GOOGLE_BOOKS_API_KEY = os.environ.get("GOOGLE_BOOKS_API_KEY") or os.environ.get("EBOOK_LIB_GOOGLE_BOOKS_API_KEY") or ""
GOOGLE_CSE_API_KEY = os.environ.get("GOOGLE_CSE_API_KEY") or os.environ.get("EBOOK_LIB_GOOGLE_CSE_API_KEY") or ""
GOOGLE_CSE_CX = os.environ.get("GOOGLE_CSE_CX") or os.environ.get("EBOOK_LIB_GOOGLE_CSE_CX") or ""
HARDCOVER_API_KEY = os.environ.get("HARDCOVER_API_KEY") or os.environ.get("EBOOK_LIB_HARDCOVER_API_KEY") or ""
HARDCOVER_GRAPHQL_URL = os.environ.get("EBOOK_LIB_HARDCOVER_GRAPHQL_URL") or "https://api.hardcover.app/v1/graphql"

# Before anything writes to the config folder: an empty one is how a new copy is
# told from one that already ran.
access = access_control.Access(
    CONFIG_DIR,
    password=os.environ.get("EBOOK_LIB_PASSWORD") or "",
    username=os.environ.get("EBOOK_LIB_USERNAME") or "",
    open_to_all=os.environ.get("EBOOK_LIB_NO_PASSWORD") == "1",
)
signin_throttle = access_control.Throttle()
sync_throttle = access_control.Throttle()
COOKIE_SECURE = os.environ.get("EBOOK_LIB_COOKIE_SECURE") == "1"
VISITOR_HEADER = (os.environ.get("EBOOK_LIB_VISITOR_HEADER") or "").strip()
CROSSPOINT_SYNC_USERNAME = os.environ.get("EBOOK_LIB_CROSSPOINT_SYNC_USERNAME") or ""
CROSSPOINT_SYNC_PASSWORD = os.environ.get("EBOOK_LIB_CROSSPOINT_SYNC_PASSWORD") or ""
PUBLIC_PATHS = {"/login", "/signed-out.js", "/style.css", "/manifest.webmanifest", "/sw.js", "/favicon.ico"}
PUBLIC_PREFIXES = ("/img/", "/vendor/")


def _visitor():
    """Whose guesses these are: the address a proxy reports, when a setting
    names the header it does that in, else the one that connected."""
    reported = request.headers.get(VISITOR_HEADER, "") if VISITOR_HEADER else ""
    return access_control.reported_address(reported) or request.remote_addr


def _load_secret_key():
    env = os.environ.get("EBOOK_LIB_SECRET_KEY")
    if env:
        return env
    path = CONFIG_DIR / "secret_key"
    try:
        if path.exists():
            return path.read_text(encoding="utf-8").strip()
        key = secrets.token_hex(32)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(key, encoding="utf-8")
        return key
    except Exception:
        return secrets.token_hex(32)


app = Flask(__name__, static_folder=str(STATIC_DIR), static_url_path="")
app.secret_key = _load_secret_key()
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=COOKIE_SECURE,
    PERMANENT_SESSION_LIFETIME=timedelta(days=30),
)
web_bundle.register_routes(app)

CONTENT_SECURITY_POLICY = "; ".join((
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' blob:",
    "img-src 'self' data: blob:",
    "font-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "connect-src 'self'",
    "frame-src 'self' blob:",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'self'",
))


@app.after_request
def _security_headers(response):
    # Foliate renders untrusted EPUB HTML in script-enabled blob iframes.
    # Restricting scripts to application-owned files prevents book-embedded
    # JavaScript from executing while retaining Foliate's WebKit event support.
    response.headers.setdefault("Content-Security-Policy", CONTENT_SECURITY_POLICY)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault(
        "Permissions-Policy",
        "camera=(), geolocation=(), microphone=()",
    )
    if TEST_COPY:
        response.headers[TEST_HEADER] = "1"
    return response


ACCESS_HTML = """<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>{{ name }} — sign in</title><style>:root{--bg:#fff;--fg:#000}@media(prefers-color-scheme:dark){:root{--bg:#000;--fg:#fff}}*{box-sizing:border-box}html,body{margin:0;height:100%;background:var(--bg);color:var(--fg);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.wrap{min-height:100%;display:flex;align-items:center;justify-content:center;padding:24px}form{width:100%;max-width:320px;border:2px solid var(--fg);padding:24px;display:flex;flex-direction:column;gap:14px}h1{margin:0;font-size:22px}input{background:var(--bg);color:var(--fg);border:2px solid var(--fg);padding:12px 14px;font-size:16px}button{background:var(--fg);color:var(--bg);border:2px solid var(--fg);padding:12px 14px;font-size:15px;font-weight:700;cursor:pointer}.err{font-size:13px;font-weight:700}p{margin:0}a{color:inherit}</style></head><body><div class="wrap"><form method="post" action="{{ action }}"><h1>{{ name }}</h1><p>{{ message }}</p>{% if show_user %}<input name="username" type="text" placeholder="Username" autocomplete="username" autofocus>{% endif %}{% if ask_current %}<input name="{{ 'current' if ask_new else 'password' }}" type="password" placeholder="{{ 'Current password' if ask_new else 'Password' }}" aria-label="{{ 'Current password' if ask_new else 'Password' }}" autocomplete="current-password" required {% if not show_user %}autofocus{% endif %}>{% endif %}{% if ask_new %}<input name="new" type="password" placeholder="New password" aria-label="New password" autocomplete="new-password" minlength="{{ min_length }}" required {% if not ask_current %}autofocus{% endif %}><input name="again" type="password" placeholder="New password again" aria-label="New password again" autocomplete="new-password" required>{% endif %}{% if error %}<div class="err" role="alert">{{ error }}</div>{% endif %}<button type="submit">{{ button }}</button>{% if ask_current and ask_new %}<a href="/">Back to library</a>{% endif %}</form></div>{% if signed_out %}<script src="/signed-out.js"></script>{% endif %}</body></html>"""


def _access_page(action, message, button, *, error="", status=200, wait=0, **fields):
    response = app.make_response(render_template_string(
        ACCESS_HTML, name="HonLib Test" if TEST_COPY else "HonLib", action=action, message=message, button=button, error=error,
        min_length=access_control.MIN_PASSWORD, signed_out=action == "/login", **fields))
    response.status_code = 429 if wait else status
    if wait:
        response.headers["Retry-After"] = str(wait)
    response.headers["Cache-Control"] = "no-store"
    return response


def _signed_in():
    mark = session.get("authed")
    return isinstance(mark, str) and hmac.compare_digest(mark, access.session_mark(app.secret_key))


def _sign_in():
    session.clear()
    session.permanent = True
    session["authed"] = access.session_mark(app.secret_key)


def _new_password():
    """(password, what is wrong with it) from the submitted form."""
    new = request.form.get("new", "")
    if len(new) < access_control.MIN_PASSWORD:
        return new, f"Use at least {access_control.MIN_PASSWORD} characters."
    if new != request.form.get("again", ""):
        return new, "The two passwords are not the same."
    return new, ""


@app.before_request
def _require_auth():
    if request.path in ("/users/auth", "/syncs/progress") or request.path.startswith("/syncs/progress/"):
        return None  # These routes check their own device credentials.
    if request.path == "/opds" or request.path.startswith("/opds/"):
        return _catalog_refusal()
    if not access.enabled or _signed_in():
        return None
    p = request.path
    if p in PUBLIC_PATHS or any(p.startswith(pre) for pre in PUBLIC_PREFIXES):
        return None
    if p.startswith("/api/"):
        return jsonify({"ok": False, "error": "auth required"}), 401
    return redirect("/login")


def _crosspoint_sync_refusal():
    """None when the device's sync credentials are right, else the answer."""
    denied = jsonify({"code": 2001, "message": "Unauthorized"}), 401
    if not CROSSPOINT_SYNC_USERNAME or not CROSSPOINT_SYNC_PASSWORD:
        return denied
    wait = sync_throttle.attempt(_visitor())
    if wait:
        return jsonify({"code": 2001, "message": access_control.wait_text(wait)}), 429, {"Retry-After": str(wait)}
    expected_key = hashlib.md5(CROSSPOINT_SYNC_PASSWORD.encode("utf-8")).hexdigest()
    user_ok = hmac.compare_digest(request.headers.get("x-auth-user", "").encode(), CROSSPOINT_SYNC_USERNAME.encode())
    key_ok = hmac.compare_digest(request.headers.get("x-auth-key", "").encode(), expected_key.encode())
    if not (user_ok and key_ok):
        return denied
    sync_throttle.passed(_visitor())
    return None


def _catalog_refusal():
    """None when an e-reader may browse the catalog, else the answer. The same
    user name and password as its sync, sent the way catalogs ask for them."""
    def refused(message, status, **headers):
        response = app.response_class(message, status, headers, mimetype="text/plain")
        response.headers["Cache-Control"] = "no-store"
        return response

    if not CROSSPOINT_SYNC_USERNAME or not CROSSPOINT_SYNC_PASSWORD:
        return refused("The e-reader catalog is off.", 404)
    challenge = {"WWW-Authenticate": 'Basic realm="HonLib", charset="UTF-8"'}
    given = request.authorization
    if given is None or given.type != "basic":
        # An e-reader asks once without a password to learn that it needs one.
        return refused("Sign in with the e-reader user name and password.", 401, **challenge)
    wait = sync_throttle.attempt(_visitor())
    if wait:
        return refused(access_control.wait_text(wait), 429, **{"Retry-After": str(wait)})
    user_ok = hmac.compare_digest((given.username or "").encode(), CROSSPOINT_SYNC_USERNAME.encode())
    password_ok = hmac.compare_digest((given.password or "").encode(), CROSSPOINT_SYNC_PASSWORD.encode())
    if not (user_ok and password_ok):
        return refused("Wrong user name or password.", 401, **challenge)
    sync_throttle.passed(_visitor())
    return None


@app.route("/users/auth")
def crosspoint_sync_auth():
    refusal = _crosspoint_sync_refusal()
    if refusal:
        return refusal
    return jsonify({"authorized": "OK"})


@app.route("/syncs/progress/<document_id>")
def crosspoint_sync_progress(document_id):
    refusal = _crosspoint_sync_refusal()
    if refusal:
        return refusal
    if not re.fullmatch(r"[a-f0-9]{32}", document_id):
        return jsonify({})
    matched = _crosspoint_sync_book(document_id)
    if not matched:
        return jsonify({})
    book, path = matched
    entry = progress.get_book_progress(book["id"])
    if not entry or not isinstance(entry.get("percent"), (int, float)):
        return jsonify({})
    if not entry["percent"] and not entry.get("cfi"):
        return jsonify({})  # taken up, not read: no place to send a device back to
    percentage = max(0.0, min(1.0, float(entry["percent"])))
    xpath = crosspoint_sync.cfi_to_xpath(path, entry.get("cfi")) or ""
    try:
        timestamp = int(datetime.fromisoformat(entry["last_opened"].replace("Z", "+00:00")).timestamp())
    except (KeyError, TypeError, ValueError):
        timestamp = 0
    response = jsonify({"document": document_id, "progress": xpath,
                        "percentage": percentage, "device": "HonLib",
                        "device_id": "honlib", "timestamp": timestamp})
    response.headers["Cache-Control"] = "no-store"
    return response


def _crosspoint_sync_book(document_id):
    if not re.fullmatch(r"[a-f0-9]{32}", document_id or ""):
        return None
    matches = []
    root = current_library_folder()
    for book in library.scan_library(root, use_cache=True):
        try:
            path = library.resolve_book_path(root, book["path"])
            if document_id in (crosspoint_sync.filename_document_id(path.name),
                               crosspoint_sync.binary_document_id(path)):
                matches.append((book, path))
        except (OSError, ValueError):
            continue
    # An ambiguous filename must never send the progress of the wrong book.
    return matches[0] if len(matches) == 1 else None


@app.route("/syncs/progress", methods=["PUT"])
def crosspoint_sync_upload():
    refusal = _crosspoint_sync_refusal()
    if refusal:
        return refusal
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"code": 2003, "message": "Invalid progress"}), 400
    document_id = data.get("document")
    matched = _crosspoint_sync_book(document_id)
    if not matched:
        return jsonify({"code": 2004, "message": "Unknown or ambiguous book"}), 404
    percentage = data.get("percentage")
    if isinstance(percentage, bool) or not isinstance(percentage, (int, float)) or not 0 <= percentage <= 1:
        return jsonify({"code": 2003, "message": "Invalid percentage"}), 400
    xpath = data.get("progress")
    if not isinstance(xpath, str) or len(xpath) > 1024:
        return jsonify({"code": 2003, "message": "Invalid position"}), 400
    book, path = matched
    # An empty CFI deliberately clears the previous one. HonLib's reader then
    # resumes by percentage when this EPUB's XPath cannot be resolved exactly.
    cfi = crosspoint_sync.xpath_to_cfi(path, xpath) or ""
    progress.update_book_progress(book["id"], cfi=cfi, percent=percentage, jumped_by="e-reader")
    if book.get("club_id"):
        _club_publish()
    return jsonify({"document": document_id, "timestamp": int(time.time())})


@app.route("/login", methods=["GET", "POST"])
def login():
    if not access.enabled or _signed_in():
        return redirect("/")
    if access.needs_setup:
        return _first_password()
    page = {"show_user": bool(access.username), "ask_current": True}
    message = "Sign in to continue."
    if access.damaged:
        return _access_page("/login", message, "Sign in", status=503, **page, error=(
            "The file holding the password can't be read. Set EBOOK_LIB_PASSWORD and restart HonLib."))
    if request.method == "POST":
        wait = signin_throttle.attempt(_visitor())
        if wait:
            return _access_page("/login", message, "Sign in", wait=wait, error=access_control.wait_text(wait), **page)
        if access.check(request.form.get("username", ""), request.form.get("password", "")):
            signin_throttle.passed(_visitor())
            _sign_in()
            return redirect("/")
        return _access_page("/login", message, "Sign in", error="Incorrect credentials.", **page)
    return _access_page("/login", message, "Sign in", **page)


def _first_password():
    message = "Choose a password for this library. You'll need it on every device."
    error = ""
    if request.method == "POST":
        new, error = _new_password()
        if not error:
            try:
                if access.choose(new):
                    _sign_in()
                return redirect("/")
            except OSError:
                app.logger.exception("Couldn't save the password")
                error = "The password couldn't be saved. Check that HonLib can write to its config folder."
    return _access_page("/login", message, "Save password", error=error, ask_new=True)


@app.route("/password", methods=["GET", "POST"])
def change_password():
    if not access.can_change:
        return redirect("/")
    message = "Change the password. Every other device will be signed out."
    fields = {"ask_current": True, "ask_new": True}
    error = ""
    if request.method == "POST":
        wait = signin_throttle.attempt(_visitor())
        if wait:
            return _access_page("/password", message, "Change password", wait=wait, error=access_control.wait_text(wait), **fields)
        if not access.check("", request.form.get("current", "")):
            error = "The current password is wrong."
        else:
            signin_throttle.passed(_visitor())
            new, error = _new_password()
        if not error:
            try:
                access.change(new)
                _sign_in()
                return redirect("/")
            except OSError:
                app.logger.exception("Couldn't save the password")
                error = "The password couldn't be saved. Check that HonLib can write to its config folder."
    return _access_page("/password", message, "Change password", error=error, **fields)


@app.route("/logout", methods=["POST"])
def logout():
    session.clear()
    return redirect("/login")


jobs = {}
jobs_lock = threading.Lock()


def new_job(kind):
    jid = uuid.uuid4().hex[:8]
    with jobs_lock:
        jobs[jid] = {"id": jid, "kind": kind, "lines": [], "done": False, "ok": None, "error": None, "cancel": False, "result": None, "started": time.time()}
    return jid


def job_log(jid, line):
    with jobs_lock:
        if jid in jobs:
            jobs[jid]["lines"].append(str(line))


def job_should_stop(jid):
    with jobs_lock:
        return bool(jobs.get(jid, {}).get("cancel"))


def finish_job(jid, ok, error=None, result=None):
    with jobs_lock:
        if jid in jobs:
            jobs[jid]["ok"] = ok
            jobs[jid]["error"] = error
            jobs[jid]["result"] = result
            jobs[jid]["done"] = True
            if error:
                jobs[jid]["lines"].append(f"ERROR: {error}")


def current_library_folder():
    return LIBRARY_FOLDER


def current_staging_folder():
    return STAGING_FOLDER


def _folders():
    return {
        "books": current_library_folder(), "staging": current_staging_folder(), "settings": CONFIG_DIR,
        "journal": journal.JOURNAL_DIR, "book club": club.CLUB_DIR if club.enabled() else None,
        "shared books": shared.own_folder() if shared.enabled() else None,
    }


def _can_write(path):
    path = Path(path).absolute()
    while not path.exists() and path != path.parent:
        path = path.parent
    return os.access(path, os.W_OK)


def _cant_write(name):
    fix = ("Set PUID and PGID in .env to that folder's owner, then start HonLib again."
           if CONTAINER_MODE else "Check that the user it runs as may write there.")
    return f"HonLib can't write to its {name} folder. {fix}"


def _write_problem(error):
    """What to tell the reader when `error` came from a folder HonLib may not
    write to, else None."""
    while error is not None and not isinstance(error, OSError):
        error = error.__cause__
    if error is None or error.errno not in (errno.EACCES, errno.EPERM, errno.EROFS):
        return None
    for path in (error.filename2, error.filename):
        if not isinstance(path, (str, os.PathLike)) or _can_write(Path(path).parent):
            continue
        for name, root in _folders().items():
            root = root and Path(root).resolve()
            if root and (root == Path(path).resolve() or root in Path(path).resolve().parents):
                return _cant_write(name)
    return None


@app.errorhandler(OSError)
def os_error(error):
    problem = _write_problem(error)
    if not problem:
        raise error
    app.logger.error("%s", error)
    return jsonify({"ok": False, "error": problem}), 503


def _add_places(books):
    """Put each book's place on it. The books are worth showing without."""
    try:
        progress.follow_books(books)
        places = progress.load_progress()["books"]
    except progress.ProgressUnavailable as e:
        app.logger.error("%s: %s", e, e.__cause__)
        places = {}
    for book in books:
        place = places.get(book["id"], {})
        book["percent"] = float(place.get("percent") or 0)
        book["last_opened"] = place.get("last_opened")
        book["not_reading"] = bool(place.get("not_reading"))
        book["reading"] = bool(place.get("reading"))
    return _add_private(books)


def _book_path_by_id(book_id):
    book = library.find_book_by_id(current_library_folder(), book_id)
    return library.resolve_book_path(current_library_folder(), book["path"]), book


def _owned_copy(meta, title=None, author=None):
    """The library's copy of this book, or None. The same book by its own key,
    or by title and author as they are about to be saved."""
    key = library.book_key_for(meta)
    name = " ".join(str(title or meta.get("title") or "").split()).casefold()
    by = library.author_key(author or meta.get("author"))
    for book in library.scan_library(current_library_folder(), use_cache=True):
        if book.get("key") == key:
            return book
        if name and name == " ".join(str(book.get("title") or "").split()).casefold() and by == library.author_key(book.get("author")):
            return book
    return None


MAX_UPLOAD = 500 * 1024 * 1024
_upload_lock = threading.Lock()


def _safe_staging_files():
    root = Path(current_staging_folder()).resolve()
    if not root.is_dir():
        return []
    files = []
    for path in sorted(root.glob("*.epub")):
        if not path.is_file():
            continue
        rel = path.relative_to(root).as_posix()
        meta = library.read_book_metadata(path)
        owned = _owned_copy(meta)
        files.append({
            "readable": library.is_valid_epub(path),
            "in_library": owned["title"] if owned else None,
            "id": hashlib.sha256(rel.encode("utf-8")).hexdigest()[:16],
            "filename": path.name,
            "title": meta["title"],
            "author": meta["author"],
            "series": meta["series"],
            "series_index": meta.get("series_index"),
        })
    return files


def _staging_path_by_id(staging_id):
    root = Path(current_staging_folder()).resolve()
    for item in _safe_staging_files():
        if item["id"] == staging_id:
            path = (root / item["filename"]).resolve()
            if root not in path.parents or path.suffix.lower() != ".epub" or not path.is_file():
                break
            return path
    raise FileNotFoundError(staging_id)


def _staging_path_by_filename(filename):
    root = Path(current_staging_folder()).resolve()
    name = Path(str(filename or "").replace("\\", "/")).name
    if not name:
        raise FileNotFoundError(filename)
    path = (root / name).resolve()
    if root not in path.parents or path.suffix.lower() != ".epub" or not path.is_file():
        raise FileNotFoundError(filename)
    return path


def _library_destination_for(path):
    return shelving.destination_for(current_library_folder(), library.read_book_metadata(path))


def _candidate_key(url):
    return hashlib.sha256(url.encode("utf-8")).hexdigest()[:16]


def _cover_candidates(title, author):
    title = (title or "").strip()
    author = (author or "").strip()
    query = " ".join(part for part in (title, author) if part).strip()
    if not query:
        return []
    buckets = {}
    order = []
    seen = set()

    def add(source, label, url):
        if not url:
            return
        url = url.replace("http://", "https://")
        if url in seen:
            return
        seen.add(url)
        if source not in buckets:
            buckets[source] = []
            order.append(source)
        buckets[source].append({"id": _candidate_key(url), "source": source, "label": label, "url": url})

    if GOOGLE_CSE_API_KEY and GOOGLE_CSE_CX:
        try:
            resp = requests.get("https://www.googleapis.com/customsearch/v1", params={
                "key": GOOGLE_CSE_API_KEY,
                "cx": GOOGLE_CSE_CX,
                "q": f"{query} book cover",
                "searchType": "image",
                "imgType": "photo",
                "safe": "active",
                "num": 6,
            }, timeout=8)
            if resp.ok:
                for item in resp.json().get("items", []):
                    add("Google Images", item.get("title") or "Google Images", item.get("link"))
        except requests.RequestException:
            pass

    try:
        params = {"q": query, "maxResults": 8}
        if GOOGLE_BOOKS_API_KEY:
            params["key"] = GOOGLE_BOOKS_API_KEY
        resp = requests.get("https://www.googleapis.com/books/v1/volumes", params=params, timeout=8)
        if resp.ok:
            for item in resp.json().get("items", []):
                info = item.get("volumeInfo") or {}
                images = info.get("imageLinks") or {}
                url = images.get("extraLarge") or images.get("large") or images.get("medium") or images.get("thumbnail") or images.get("smallThumbnail")
                label = info.get("title") or "Google Books"
                add("Google Books", label, url)
    except requests.RequestException:
        pass

    if HARDCOVER_API_KEY:
        try:
            hardcover_auth = HARDCOVER_API_KEY if HARDCOVER_API_KEY.lower().startswith("bearer ") else f"Bearer {HARDCOVER_API_KEY}"
            gql = """
            query CoverSearch($query: String!) {
              search(query: $query, query_type: "Book") {
                results
              }
            }
            """
            resp = requests.post(
                HARDCOVER_GRAPHQL_URL,
                json={"query": gql, "variables": {"query": query}},
                headers={"Authorization": hardcover_auth, "Content-Type": "application/json"},
                timeout=8,
            )
            if resp.ok:
                results = ((resp.json().get("data") or {}).get("search") or {}).get("results") or []
                if isinstance(results, dict):
                    results = results.get("hits") or results.get("items") or results.get("results") or list(results.values())
                if not isinstance(results, list):
                    results = []
                for item in results[:8]:
                    document = item.get("document") if isinstance(item, dict) else None
                    book = document or item
                    if not isinstance(book, dict):
                        continue
                    label = book.get("title") or book.get("name") or "Hardcover"
                    image = book.get("image") or book.get("cached_image") or book.get("cover")
                    if isinstance(image, dict):
                        image = image.get("url") or image.get("image_url")
                    add("Hardcover", label, image)
        except requests.RequestException:
            pass

    # Interleave across sources round-robin so every provider is represented
    # (otherwise one prolific source like Google Books fills the whole cap).
    out = []
    idx = 0
    while len(out) < 6:
        progressed = False
        for source in order:
            bucket = buckets[source]
            if idx < len(bucket):
                out.append(bucket[idx])
                progressed = True
                if len(out) >= 6:
                    break
        if not progressed:
            break
        idx += 1
    covers.remember(candidate["url"] for candidate in out)
    return out


def _cover_response(url):
    content, mime = covers.fetch(url)
    from io import BytesIO
    resp = send_file(BytesIO(content), mimetype=mime)
    resp.headers["Cache-Control"] = "public, max-age=86400"
    return resp


def run_irc_search(jid, query):
    try:
        result = irc.client.search(query, log=lambda line: job_log(jid, line), stop=lambda: job_should_stop(jid))
        finish_job(jid, True, result=result)
    except Exception as e:
        finish_job(jid, False, str(e))


def run_irc_download(jid, result):
    try:
        Path(current_staging_folder()).mkdir(parents=True, exist_ok=True)
        dest = irc.client.download(result, current_staging_folder(), log=lambda line: job_log(jid, line), stop=lambda: job_should_stop(jid))
        if not library.is_valid_epub(dest):
            Path(dest).unlink(missing_ok=True)
            raise ValueError("Downloaded file is not a valid EPUB")
        finish_job(jid, True, result={"path": str(dest)})
    except Exception as e:
        finish_job(jid, False, _write_problem(e) or str(e))


@app.route("/")
def index():
    return send_from_directory(STATIC_DIR, "index.html")


@app.route("/api/config")
def config():
    return jsonify({"folder": current_library_folder(), "staging": current_staging_folder(), "exists": Path(current_library_folder()).is_dir(), "locked": CONTAINER_MODE})


DICT_CACHE_DIR = CONFIG_DIR / "dict-cache"


def _is_dictionary_word(word):
    """One word in Latin letters, accents included. app.js (wordToLookUp) draws
    the same line."""
    latin = lambda c: c.isalpha() and "LATIN" in unicodedata.name(c, "")
    return 0 < len(word) <= 64 and latin(word[0]) and all(latin(c) or c in "'-" for c in word)


DICT_NEGATIVE_CACHE_SECONDS = 15 * 60


@app.route("/api/dictionary/<word>")
def dictionary(word):
    # Use FreeDictionaryAPI's Wiktionary data first, with dictionaryapi.dev as
    # a fallback. Cache successful results so repeat lookups are instant and
    # work offline. Older releases cached failures forever, so discard those.
    # One form for a letter with its accent, however the book wrote it.
    word = unicodedata.normalize("NFC", (word or "").strip().lower())
    if not _is_dictionary_word(word):
        return jsonify({"word": word, "notFound": True})
    cache_file = DICT_CACHE_DIR / f"{word}.json"
    try:
        if cache_file.is_file():
            cached = json.loads(cache_file.read_text("utf-8"))
            if isinstance(cached, dict) and not cached.get("notFound") and cached.get("meanings"):
                return jsonify(cached)
            if (
                isinstance(cached, dict)
                and cached.get("notFound")
                and isinstance(cached.get("expiresAt"), (int, float))
                and cached["expiresAt"] > time.time()
            ):
                return jsonify({"word": word, "notFound": True})
            # Clear permanent negative-cache entries written by older releases.
            cache_file.unlink(missing_ok=True)
    except (OSError, ValueError):
        pass

    # This provider supplies English entries from Wiktionary and is reachable
    # where dictionaryapi.dev may time out. Keep a short connect/read timeout so
    # the backup has a chance to answer promptly when the primary is unavailable.
    encoded_word = quote(word, safe="'-")
    status, data = _dictionary_request(
        f"https://freedictionaryapi.com/api/v1/entries/en/{encoded_word}",
        timeout=(3, 6),
    )
    primary_not_found = status == 404
    if status == 200:
        try:
            payload = _trim_free_dictionary(word, data)
        except (TypeError, ValueError):
            payload = {"word": word, "notFound": True}
        if not payload.get("notFound"):
            _cache_dictionary(cache_file, payload)
            return jsonify(payload)
        primary_not_found = True

    # Retain the existing provider as a fallback. A temporary error from one
    # source must never be mistaken for a durable missing-word result.
    status, data = _dictionary_request(
        f"https://api.dictionaryapi.dev/api/v2/entries/en/{encoded_word}",
        timeout=(3, 6),
    )
    fallback_not_found = status == 404
    if status == 200:
        try:
            payload = _trim_dictionary(word, data)
        except (TypeError, ValueError):
            payload = {"word": word, "notFound": True}
        if not payload.get("notFound"):
            _cache_dictionary(cache_file, payload)
            return jsonify(payload)
        fallback_not_found = True

    if primary_not_found and fallback_not_found:
        _cache_dictionary(
            cache_file,
            {"word": word, "notFound": True, "expiresAt": time.time() + DICT_NEGATIVE_CACHE_SECONDS},
        )
        return jsonify({"word": word, "notFound": True})
    return jsonify({"word": word, "unavailable": True}), 503


def _dictionary_request(url, timeout):
    """Return (status, JSON body) while turning transport/JSON failures into status 0."""
    try:
        resp = requests.get(url, timeout=timeout)
    except requests.RequestException:
        return 0, None
    if resp.status_code != 200:
        return resp.status_code, None
    try:
        return 200, resp.json()
    except (TypeError, ValueError):
        return 0, None


def _cache_dictionary(cache_file, payload):
    try:
        DICT_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        cache_file.write_text(json.dumps(payload), "utf-8")
    except OSError:
        pass


def _trim_free_dictionary(word, data):
    """Convert FreeDictionaryAPI's structured Wiktionary response for the reader."""
    if not isinstance(data, dict) or not isinstance(data.get("entries"), list):
        raise ValueError("Unexpected dictionary response")
    phonetic = ""
    meanings = []
    for entry in data["entries"]:
        if not isinstance(entry, dict):
            continue
        language = entry.get("language")
        if not isinstance(language, dict) or not str(language.get("code") or "").startswith("en"):
            continue
        if not phonetic:
            phonetic = next((
                p["text"] for p in entry.get("pronunciations") or []
                if isinstance(p, dict) and isinstance(p.get("text"), str) and p["text"]
            ), "")
        definitions = []
        for sense in entry.get("senses") or []:
            if isinstance(sense, dict) and isinstance(sense.get("definition"), str) and sense["definition"]:
                definitions.append(sense["definition"])
            if len(definitions) >= 4:
                break
        if definitions:
            pos = entry.get("partOfSpeech")
            meanings.append({
                "partOfSpeech": pos if isinstance(pos, str) else "",
                "definitions": definitions,
            })
        if len(meanings) >= 4:
            break
    if not meanings:
        return {"word": word, "notFound": True}

    source = data.get("source")
    source_url = source.get("url") if isinstance(source, dict) else ""
    parsed_source = urlsplit(source_url) if isinstance(source_url, str) else None
    if not (
        parsed_source
        and parsed_source.scheme == "https"
        and parsed_source.netloc == "en.wiktionary.org"
        and parsed_source.path.startswith("/wiki/")
    ):
        source_url = "https://en.wiktionary.org/wiki/" + quote(word, safe="'-")
    return {"word": word, "phonetic": phonetic, "meanings": meanings, "sourceUrl": source_url}


def _trim_dictionary(word, entries):
    # Reduce the upstream response to just what the popover renders: a phonetic
    # and part-of-speech-grouped definition strings (a handful per part of speech).
    phonetic = ""
    meanings = []
    for entry in entries if isinstance(entries, list) else []:
        if not isinstance(entry, dict):
            continue
        if not phonetic:
            phonetic = entry.get("phonetic") if isinstance(entry.get("phonetic"), str) else ""
            if not phonetic:
                phonetic = next((p.get("text") for p in entry.get("phonetics") or [] if isinstance(p, dict) and isinstance(p.get("text"), str) and p["text"]), "")
        for meaning in entry.get("meanings") or []:
            if not isinstance(meaning, dict):
                continue
            defs = [d["definition"] for d in meaning.get("definitions") or [] if isinstance(d, dict) and isinstance(d.get("definition"), str) and d["definition"]][:4]
            if defs:
                pos = meaning.get("partOfSpeech")
                meanings.append({"partOfSpeech": pos if isinstance(pos, str) else "", "definitions": defs})
    if not meanings:
        return {"word": word, "notFound": True}
    return {"word": word, "phonetic": phonetic, "meanings": meanings[:4]}


@app.errorhandler(progress.ProgressUnavailable)
def progress_unavailable(error):
    app.logger.error("%s: %s", error, error.__cause__)
    return jsonify({"ok": False, "error": _write_problem(error) or str(error)}), 503


@app.route("/api/progress", methods=["GET"])
def get_progress():
    data = progress.load_progress()
    data.pop("keys", None)
    data.pop("moved", None)
    recovered = progress.recovery_notice()
    if recovered:
        data["recovered"] = recovered
    return jsonify(data)


@app.route("/api/progress", methods=["POST"])
def post_progress():
    data = request.get_json(force=True) or {}
    book_id = (data.get("book_id") or "").strip()
    if not book_id:
        return jsonify({"ok": False, "error": "book_id required"}), 400
    result = progress.update_book_progress(
        book_id, cfi=data.get("cfi"), percent=data.get("percent"), base=data.get("base"),
        first=data.get("first") is True, age=data.get("age"),
    )
    if result.get("stale"):
        return jsonify({"ok": False, "stale": True, "book_id": book_id, "entry": result["entry"]}), 409
    if _is_club_book(book_id):
        _club_publish()
    return jsonify({"ok": True, "book_id": book_id, "entry": result["entry"]})


@app.route("/api/progress/replaced", methods=["POST"])
def forget_replaced_place():
    data = request.get_json(silent=True) or {}
    book_id = str(data.get("book_id") or "").strip()
    if not book_id:
        return jsonify({"ok": False, "error": "book_id required"}), 400
    progress.forget_replaced(book_id)
    return jsonify({"ok": True})


@app.route("/api/progress/not-reading", methods=["POST"])
def set_not_reading():
    """Take a started book out of In Progress, or put it back, place and all."""
    data = request.get_json(silent=True) or {}
    book_id = str(data.get("book_id") or "").strip()
    if not book_id or not isinstance(data.get("not_reading"), bool):
        return jsonify({"ok": False, "error": "book_id and not_reading required"}), 400
    entry = progress.set_not_reading(book_id, data["not_reading"])
    if entry is None:
        return jsonify({"ok": False, "error": "This book hasn't been started"}), 404
    if club.enabled() and _is_club_book(book_id):
        _club_publish()
    return jsonify({"ok": True, "book_id": book_id, "entry": entry})


@app.route("/api/progress/reset", methods=["POST"])
def reset_progress():
    data = request.get_json(force=True) or {}
    book_id = (data.get("book_id") or "").strip()
    if not book_id:
        return jsonify({"ok": False, "error": "book_id required"}), 400
    if progress.reset_book_progress(book_id) and club.enabled() and _is_club_book(book_id):
        _club_publish()
    return jsonify({"ok": True, "book_id": book_id})


@app.route("/api/bookmarks", methods=["POST"])
def post_bookmark():
    data = request.get_json(force=True) or {}
    book_id = (data.get("book_id") or "").strip()
    cfi = (data.get("cfi") or "").strip()
    if not book_id:
        return jsonify({"ok": False, "error": "book_id required"}), 400
    if not cfi:
        return jsonify({"ok": False, "error": "cfi required"}), 400
    bookmarks = progress.update_bookmark(
        book_id,
        cfi=cfi,
        add=bool(data.get("bookmarked")),
        percent=data.get("percent"),
        label=data.get("label"),
    )
    return jsonify({"ok": True, "book_id": book_id, "bookmarks": bookmarks})


# ---- Annotations ---------------------------------------------------------
# Passages and journals are documents the reader writes whole. The server keeps
# whichever version of a document is newer and hands changes back out; what a
# document means (which journal a highlight is filed in, and why) is decided on
# the device, so that it can be decided with no server in reach.

@app.route("/api/journal/sync")
def journal_sync():
    data = journal.store.changes(request.args.get("since"))
    try:
        data["club_journal"] = _club_journal_state()
    except OSError as e:
        app.logger.warning("book club: could not sync journal: %s", e)
    return jsonify(data)


@app.route("/api/club/journal")
def club_journal():
    # The Android bridge mirrors only the personal sync fields. Its cloud
    # passthrough serves the shared snapshot to the same web bundle.
    return jsonify(_club_journal_state())


@app.route("/api/journal/<kind>/<doc_id>", methods=["POST"])
def journal_put(kind, doc_id):
    if kind not in journal.KINDS:
        abort(404)
    if doc_id.startswith("club-"):
        return jsonify({"ok": False, "error": "Shared journal documents are managed by the book club"}), 400
    # JSON only, for the same reason as book deletion: a cross-site HTML form
    # cannot send this content type.
    if not request.is_json:
        return jsonify({"ok": False, "error": "JSON request required"}), 415
    try:
        doc = journal.normalize(kind, request.get_json(silent=True), doc_id)
        applied, stored = journal.store.put(kind, doc)
    except journal.InvalidDocument as e:
        return jsonify({"ok": False, "error": str(e)}), 400
    # `doc` is what is on record now. When the write lost to a newer version,
    # that is the version the device should take up.
    return jsonify({"ok": True, "applied": applied, "doc": stored})


@app.route("/api/journal/search")
def journal_search():
    passages = journal.store.search(
        request.args.get("q", ""),
        journal=request.args.get("journal") or None,
        tag=request.args.get("tag") or None,
    )
    return jsonify({"passages": passages})


@app.route("/api/journal/journals/<doc_id>/export.md")
def journal_export(doc_id):
    doc = journal.store.get("journals", doc_id) if journal.ID_RE.match(doc_id) else None
    if not doc or doc.get("deleted"):
        abort(404)
    books = library.scan_library(current_library_folder(), use_cache=True)
    text = journal.render_markdown(doc, journal.store.all("passages"), books)
    from io import BytesIO
    resp = send_file(
        BytesIO(text.encode("utf-8")),
        mimetype="text/markdown",
        as_attachment=True,
        download_name=f"{_safe_name(doc.get('name'), 'Journal')}.md",
    )
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.route("/api/jobs/<jid>")
def job_status(jid):
    since = int(request.args.get("since", 0))
    with jobs_lock:
        j = jobs.get(jid)
        if not j:
            return jsonify({"ok": False, "error": "Unknown job"}), 404
        lines = j["lines"][since:]
        return jsonify({"ok": True, "done": j["done"], "error": j["error"], "success": j["ok"], "result": j.get("result"), "next": since + len(lines), "lines": lines})


@app.route("/api/jobs/<jid>/cancel", methods=["POST"])
def cancel_job(jid):
    with jobs_lock:
        if jid not in jobs:
            return jsonify({"ok": False}), 404
        jobs[jid]["cancel"] = True
    return jsonify({"ok": True})


@app.route("/api/features")
def features():
    # Books and staging say so when something is done with them, and a books
    # folder may be read-only on purpose. In these, a save fails unseen.
    club_folders = club.shared_folders() if club.enabled() else []
    shared_folders = [shared.own_folder()] if shared.enabled() else []
    cant_write = [name for name, paths in (("settings", [CONFIG_DIR]), ("journal", [journal.JOURNAL_DIR]), ("book club", club_folders),
                                            ("shared books", shared_folders))
                  if not all(_can_write(path) for path in paths)]
    return jsonify({"irc": HAS_IRC, "shared": shared.enabled(), "signed_in": access.enabled, "can_change_password": access.can_change,
                    "cant_write": [_cant_write(name) for name in cant_write]})


@app.route("/api/irc/status")
def irc_status():
    if not HAS_IRC:
        return jsonify({"available": False}), 503
    return jsonify(irc.client.status())


@app.route("/api/irc/search", methods=["POST"])
def irc_search():
    if not HAS_IRC:
        return jsonify({"ok": False, "error": "irc plugin not installed"}), 503
    data = request.get_json(force=True) or {}
    query = (data.get("query") or "").strip()
    if not query:
        return jsonify({"ok": False, "error": "query required"}), 400
    jid = new_job("irc-search")
    threading.Thread(target=run_irc_search, args=(jid, query), daemon=True).start()
    return jsonify({"ok": True, "job_id": jid})


@app.route("/api/irc/download", methods=["POST"])
def irc_download():
    if not HAS_IRC:
        return jsonify({"ok": False, "error": "irc plugin not installed"}), 503
    data = request.get_json(force=True) or {}
    result = data.get("result")
    if not isinstance(result, dict):
        return jsonify({"ok": False, "error": "result required"}), 400
    jid = new_job("irc-download")
    threading.Thread(target=run_irc_download, args=(jid, result), daemon=True).start()
    return jsonify({"ok": True, "job_id": jid})


@app.route("/api/staging")
def list_staging():
    return jsonify({"folder": current_staging_folder(), "items": _safe_staging_files()})


@app.route("/api/staging/<staging_id>/discard", methods=["POST"])
def discard_staged_book(staging_id):
    if not request.is_json:
        return jsonify({"ok": False, "error": "JSON request required"}), 415
    try:
        _staging_path_by_id(staging_id).unlink()
    except FileNotFoundError:
        return jsonify({"ok": False, "error": "Staged book not found"}), 404
    except OSError as e:
        return jsonify({"ok": False, "error": _write_problem(e) or f"Could not discard it: {e.strerror or e}"}), 500
    return jsonify({"ok": True})


@app.route("/api/staging/upload", methods=["POST"])
def upload_to_staging():
    """An EPUB as the request body, with its name in ?name=.

    Not a form upload: a page on another site can send one of those with the
    reader's own session, but not this content type.
    """
    if request.mimetype != "application/epub+zip":
        return jsonify({"ok": False, "error": "Only EPUB files can be added"}), 415
    too_large = jsonify({"ok": False, "error": f"Files can be up to {MAX_UPLOAD // 1024 ** 2} MB"}), 413
    if (request.content_length or 0) > MAX_UPLOAD:
        return too_large
    root = Path(current_staging_folder())
    given = Path(str(request.args.get("name") or "").replace("\\", "/")).name
    stem = _safe_name(given[:-5] if given.lower().endswith(".epub") else given, "Book")
    while len(stem.encode("utf-8")) > 200:
        stem = stem[:-1]
    # Out of sight of the staging list until it is whole and known to be a book.
    incoming = root / ".incoming"
    tmp = incoming / f"{uuid.uuid4().hex}.epub"
    try:
        incoming.mkdir(parents=True, exist_ok=True)
        size = 0
        with tmp.open("wb") as f:
            while chunk := request.stream.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_UPLOAD:
                    return too_large
                f.write(chunk)
        if not library.is_valid_epub(tmp):
            return jsonify({"ok": False, "error": "This file isn't a readable EPUB"}), 400
        with _upload_lock:
            dest = next(p for n in range(1, 10000)
                        if not (p := root / (f"{stem}.epub" if n == 1 else f"{stem} ({n}).epub")).exists())
            os.replace(tmp, dest)
    except OSError as e:
        app.logger.exception("Upload failed")
        return jsonify({"ok": False, "error": _write_problem(e) or f"Could not save it: {e.strerror or e}"}), 500
    finally:
        tmp.unlink(missing_ok=True)
    return jsonify({"ok": True, "filename": dest.name})


@app.route("/api/cover-proxy")
def cover_proxy():
    url = request.args.get("url", "")
    try:
        return _cover_response(url)
    except Exception:
        abort(404)


@app.route("/api/staging/<staging_id>/cover-candidates", methods=["POST"])
def staging_cover_candidates(staging_id):
    try:
        _staging_path_by_id(staging_id)
    except FileNotFoundError:
        return jsonify({"ok": False, "error": "Staged book not found"}), 404
    data = request.get_json(silent=True) or {}
    candidates = _cover_candidates(data.get("title"), data.get("author"))
    return jsonify({"ok": True, "candidates": candidates})


@app.route("/api/staging/<staging_id>/import", methods=["POST"])
def import_staged_book(staging_id):
    data = request.get_json(silent=True) or {}
    try:
        src = _staging_path_by_id(staging_id)
    except FileNotFoundError:
        try:
            src = _staging_path_by_filename(data.get("filename"))
        except FileNotFoundError:
            return jsonify({"ok": False, "error": "Staged book not found"}), 404
    picked = []
    if data.get("book_club"):
        picked, problem = _club_picked(data["book_club"])
        if problem:
            return jsonify({"ok": False, "error": problem}), 400
    if not library.is_valid_epub(src):
        return jsonify({"ok": False, "error": "This file isn't a readable EPUB"}), 400
    # Asked before the file is touched, so that saying no leaves it as it was.
    if data.get("allow_duplicate") is not True:
        owned = _owned_copy(library.read_book_metadata(src), data.get("title"), data.get("author"))
        if owned:
            return jsonify({"ok": False, "duplicate": True, "error":
                            f"\u201c{owned['title']}\u201d is already in your library."}), 409
    try:
        if any(k in data for k in ("title", "author", "series", "series_index")):
            library.write_book_metadata(
                src,
                title=data.get("title"),
                author=data.get("author"),
                series=data.get("series"),
                series_index=data.get("series_index"),
            )
        if data.get("cover_url"):
            library.replace_book_cover(src, covers.fetch(data.get("cover_url"))[0])
        if picked:
            # Last edit to the file: from here on its pages stay as they are.
            _start_club(src, picked)
        if data.get("private") is True and shared.enabled():
            # Before it is on the shelves, so the others never get to see it.
            key = library.book_key_for(library.read_book_metadata(src))
            shared.change_settings(_shared_settings_path(), lambda s: shared.set_private(s, {"key": key}, only_book=True))
        dest = _library_destination_for(src)
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(dest))
        books = _add_places(library.refresh_library(current_library_folder()))
        _club_publish(books)  # which also offers it to those invited
        _shared_publish(books)
        return jsonify({
            "ok": True,
            "path": dest.relative_to(Path(current_library_folder()).resolve()).as_posix(),
            "books": books,
            "groups": library.group_books(books),
            "asked": [club.display_name(m) for m in picked],
        })
    except Exception as e:
        return jsonify({"ok": False, "error": _write_problem(e) or str(e)}), 500


def _library_answer(books):
    answer = {"folder": current_library_folder(), "books": books, "groups": library.group_books(books)}
    if TEST_COPY:
        answer["test"] = True
    return jsonify(answer)


@app.route("/api/library")
def list_library():
    _club_publish()
    books = _add_places(library.scan_library(current_library_folder(), use_cache=True))
    _shared_publish(books)
    return _library_answer(books)


@app.route("/api/library/refresh", methods=["POST"])
def refresh_library():
    books = _add_places(library.refresh_library(current_library_folder()))
    _club_publish(books)
    _shared_publish(books)
    return _library_answer(books)


@app.route("/api/book/<book_id>/delete", methods=["POST"])
def delete_book(book_id):
    # Requiring JSON keeps a destructive cookie-authenticated endpoint from
    # being callable by a cross-site HTML form. The app sends an empty object.
    if not request.is_json:
        return jsonify({"ok": False, "error": "JSON request required"}), 415
    try:
        path, book = _book_path_by_id(book_id)
    except (FileNotFoundError, ValueError):
        return jsonify({"ok": False, "error": "Book not found"}), 404
    try:
        # Delete in place. In particular, do not move the EPUB through staging:
        # the staging importer would see it as a new download and add it again.
        path.unlink()
    except FileNotFoundError:
        library.refresh_library(current_library_folder())
        return jsonify({"ok": False, "error": "Book not found"}), 404
    except OSError as e:
        return jsonify({"ok": False, "error": _write_problem(e) or f"Could not delete book: {e.strerror or str(e)}"}), 500

    try:
        progress.delete_book_data(book_id)
    except progress.ProgressUnavailable as e:
        # The book is gone either way, and that is what was asked.
        app.logger.error("%s: %s", e, e.__cause__)
    books = _add_places(library.refresh_library(current_library_folder()))
    _club_publish(books)
    _shared_publish(books)
    return jsonify({
        "ok": True,
        "deleted": {"id": book_id, "title": book.get("title") or path.stem},
        "folder": current_library_folder(),
        "books": books,
        "groups": library.group_books(books),
    })


@app.route("/api/book/<book_id>/file")
def book_file(book_id):
    try:
        path, _ = _book_path_by_id(book_id)
    except (FileNotFoundError, ValueError):
        return jsonify({"ok": False, "error": "Book not found"}), 404
    return send_file(path, mimetype="application/epub+zip", as_attachment=False, download_name=path.name)


@app.route("/api/book/<book_id>/cover")
def book_cover(book_id):
    try:
        path, _ = _book_path_by_id(book_id)
    except (FileNotFoundError, ValueError):
        return jsonify({"ok": False, "error": "Book not found"}), 404
    try:
        content, mime, etag = library.cover_thumbnail(path, CONFIG_DIR / "cover-cache")
    except Exception:
        abort(404)
    if request.if_none_match and etag in request.if_none_match:
        return "", 304
    from io import BytesIO
    resp = send_file(BytesIO(content), mimetype=mime)
    resp.set_etag(etag)
    resp.headers["Cache-Control"] = "public, max-age=604800"
    return resp


# ---- Catalog for e-readers ---------------------------------------------------
# _require_auth has already checked the e-reader's user name and password.

def _catalog_books():
    return library.scan_library(current_library_folder(), use_cache=True)


def _catalog_page(content, kind):
    response = app.response_class(content, content_type=f"{kind};charset=utf-8")
    response.headers["Cache-Control"] = "no-store"
    return response


def _page_number():
    return request.args.get("page", 1, type=int)


@app.route("/opds", strict_slashes=False)
def catalog():
    return _catalog_page(opds.root(_catalog_books()), opds.NAVIGATION)


@app.route("/opds/new")
def catalog_new():
    return _catalog_page(opds.book_list(opds.newest(_catalog_books()), "/opds/new", "Recently added", _page_number()), opds.ACQUISITION)


@app.route("/opds/titles")
def catalog_titles():
    return _catalog_page(opds.book_list(opds.by_title(_catalog_books()), "/opds/titles", "Titles", _page_number()), opds.ACQUISITION)


def _catalog_shelves(path, title, shelves, books_on):
    books, key = _catalog_books(), request.args.get("name", "")
    known = shelves(books)
    if not key:
        return _catalog_page(opds.shelf_list(books, known, path, title, _page_number()), opds.NAVIGATION)
    name = next((name for k, name, _ in known if k == key), None)
    if name is None:
        abort(404)
    return _catalog_page(opds.book_list(books_on(books, key), path, name, _page_number(), name=key), opds.ACQUISITION)


@app.route("/opds/authors")
def catalog_authors():
    return _catalog_shelves("/opds/authors", "Authors", opds.authors, opds.by_author)


@app.route("/opds/series")
def catalog_series():
    return _catalog_shelves("/opds/series", "Series", opds.series, opds.in_series)


@app.route("/opds/search")
def catalog_search():
    query = request.args.get("q", "").strip()[:200]
    found = opds.search(_catalog_books(), query)
    return _catalog_page(opds.book_list(found, "/opds/search", f"Search: {query}", _page_number(), q=query), opds.ACQUISITION)


@app.route("/opds/book/<book_id>.epub")
def catalog_book(book_id):
    try:
        path, _ = _book_path_by_id(book_id)
    except (FileNotFoundError, ValueError):
        abort(404)
    response = send_file(path, mimetype="application/epub+zip", as_attachment=True, download_name=path.name)
    response.headers["Cache-Control"] = "private, no-cache"
    return response


@app.route("/opds/cover/<book_id>")
def catalog_cover(book_id):
    try:
        path, _ = _book_path_by_id(book_id)
        content, _, _ = library.cover_thumbnail(path, CONFIG_DIR / "cover-cache")
        content = opds.plain_jpeg(content)
    except Exception:
        abort(404)
    response = app.response_class(content, mimetype="image/jpeg")
    response.headers["Cache-Control"] = "private, max-age=604800"
    return response


@app.route("/api/e-reader")
def e_reader():
    """What to type on an e-reader. Never the password."""
    on = bool(CROSSPOINT_SYNC_USERNAME and CROSSPOINT_SYNC_PASSWORD)
    # Behind a proxy the request itself may arrive over plain HTTP.
    secure = COOKIE_SECURE or request.is_secure or request.headers.get("X-Forwarded-Proto") == "https"
    response = jsonify({"on": on, "username": CROSSPOINT_SYNC_USERNAME if on else "",
                        "address": f"{'https' if secure else 'http'}://{request.host}"})
    response.headers["Cache-Control"] = "no-store"
    return response


# ---- Shared ----------------------------------------------------------------

def _shared_settings_path():
    return CONFIG_DIR / "shared.json"


def _add_private(books):
    """Say which books the others can't see, where there are others."""
    if shared.enabled():
        try:
            settings = shared.load_settings(_shared_settings_path())
        except shared.SettingsUnreadable:
            return books
        for book in books:
            book["private"], book["private_series"] = shared.private_by(book, settings)
    return books


def _shared_publish(books=None):
    if not shared.enabled():
        return
    root = current_library_folder()
    try:
        shared.publish(books if books is not None else library.scan_library(root, use_cache=True),
                       shared.load_settings(_shared_settings_path()),
                       lambda book: library.resolve_book_path(root, book["path"]))
    except (OSError, shared.SettingsUnreadable) as e:
        app.logger.warning("shared: could not publish: %s", e)


@app.errorhandler(shared.SettingsUnreadable)
def shared_settings_unreadable(error):
    app.logger.error("shared: %s: %s", error, error.__cause__)
    return jsonify({"ok": False, "error": "What you keep private can't be read, so nothing about sharing was changed."}), 503


def _shared_state():
    on = shared.load_settings(_shared_settings_path())["on"]
    # Whoever doesn't show their books doesn't see the others' either. What is
    # on the shelves already, club books too, is left out.
    books = [b for b in shared.everything() if _owned_copy(b) is None] if on else []
    return {"ok": True, "on": on, "books": [{
        "id": b["sha256"], "title": b["title"], "author": " & ".join(library.author_list(b["author"])), "series": b["series"],
        "series_index": b["series_index"], "has_cover": bool(b["has_cover"]),
        # The first to have it asked for it. The others added it after them.
        "requested_by": [club.display_name(c["member"]) for c in b["copies"]],
    } for b in books]}


@app.route("/api/shared")
def shared_books():
    if not shared.enabled():
        abort(404)
    _shared_publish()
    return jsonify(_shared_state())


@app.route("/api/shared", methods=["POST"])
def switch_shared():
    if not shared.enabled():
        abort(404)
    data = request.get_json(silent=True) or {}
    if not isinstance(data.get("on"), bool):
        return jsonify({"ok": False, "error": "JSON request required"}), 415
    shared.change_settings(_shared_settings_path(), lambda s: s.update(on=data["on"]))
    _shared_publish()
    return jsonify(_shared_state())


@app.route("/api/shared/<sha>/cover")
def shared_cover(sha):
    if not shared.enabled() or not shared.load_settings(_shared_settings_path())["on"]:
        abort(404)
    return _cover_of_file(shared.file_of(sha))


def _cover_of_file(path):
    if path is None:
        abort(404)
    try:
        content, mime, _ = library.cover_thumbnail(path, CONFIG_DIR / "cover-cache")
    except Exception:
        abort(404)
    from io import BytesIO
    resp = send_file(BytesIO(content), mimetype=mime)
    # Private, because the address is no secret and the book may become one.
    resp.headers["Cache-Control"] = "private, max-age=86400"
    return resp


@app.route("/api/shared/<sha>/add", methods=["POST"])
def add_shared_book(sha):
    if not request.is_json:
        return jsonify({"ok": False, "error": "JSON request required"}), 415
    if not shared.enabled() or not shared.load_settings(_shared_settings_path())["on"]:
        abort(404)
    with _upload_lock:
        src = shared.file_of(sha)
        if src is None:
            return jsonify({"ok": False, "error": "This book is no longer shared."}), 404
        library.refresh_library(current_library_folder())
        if _owned_copy(library.read_book_metadata(src)):
            return jsonify({"ok": False, "duplicate": True, "error": "This book is already in your library."}), 409
        try:
            shared.add(sha, _library_destination_for)
        except FileNotFoundError:
            return jsonify({"ok": False, "error": "This book is no longer shared."}), 404
        except ValueError as e:
            return jsonify({"ok": False, "error": str(e)}), 500
    books = _add_places(library.refresh_library(current_library_folder()))
    _club_publish(books)
    _shared_publish(books)
    return _library_answer(books)


@app.route("/api/book/<book_id>/private", methods=["POST"])
def keep_private(book_id):
    """{"book": bool} and {"series": bool}: whether the others may see it."""
    if not shared.enabled():
        abort(404)
    data = request.get_json(silent=True) or {}
    if not data or any(not isinstance(data.get(k), (bool, type(None))) for k in ("book", "series")):
        return jsonify({"ok": False, "error": "JSON request required"}), 415
    try:
        _, book = _book_path_by_id(book_id)
    except (FileNotFoundError, ValueError):
        return jsonify({"ok": False, "error": "Book not found"}), 404
    shared.change_settings(_shared_settings_path(),
                           lambda s: shared.set_private(s, book, only_book=data.get("book"), series=data.get("series")))
    books = _add_places(library.scan_library(current_library_folder(), use_cache=True))
    _shared_publish(books)
    return _library_answer(books)


# ---- Book club -------------------------------------------------------------

_club_journal_lock = threading.Lock()
_club_progress_lock = threading.Lock()


def _club_journal_state():
    if not club.enabled():
        return None
    with _club_journal_lock:
        books = library.scan_library(current_library_folder(), use_cache=True)
        own = club.publish_journal(books, journal.store.all("passages"))
        return club.journal_state(books, own)


def _club_publish(books=None):
    """Share this member's place in their club books (see club.py)."""
    if not club.enabled():
        return
    root = current_library_folder()
    try:
        with _club_progress_lock:
            if books is None:
                books = library.scan_library(root, use_cache=True)
            club.publish_progress(books, progress.load_progress().get("books", {}),
                                  lambda book: library.resolve_book_path(root, book["path"]))
    except Exception as e:
        app.logger.warning("book club: could not publish progress: %s", e)


def _club_copies(path, books):
    """The books on the shelves that are this one, and in no club yet."""
    meta = library.read_book_metadata(path)
    key = library.book_key_for(meta)
    name = lambda b: (" ".join(str(b.get("title") or "").split()).casefold(), library.author_key(b.get("author")))
    return [b for b in books if not b.get("club_id") and (b.get("key") == key or (name(meta)[0] and name(b) == name(meta)))]


def _club_picked(value):
    """(members, problem) from a list of the members to read with."""
    if not club.enabled():
        return [], "Book club isn't set up on this server"
    partners = club.partners()
    if not partners:
        return [], "Nobody else has joined the book club yet"
    if not isinstance(value, list) or not value:
        return [], "Choose who to read with"
    if any(m not in partners for m in value):
        return [], "Someone you chose isn't in the book club any more"
    return [m for m in partners if m in value], None


def _start_club(path, picked):
    """Make the EPUB at `path` a club book for these members."""
    club_id = _club_reading(path, picked) or club.new_club_id()
    library.write_club_id(path, club_id)
    if club.may_invite(club_id):
        _club_invite(club_id, picked)


def _club_invite(club_id, picked):
    with _club_progress_lock:
        club.invite(club_id, picked)


def _club_reading(path, picked):
    """The club this reader is invited to read this book in, if everyone picked
    is in it or invited too: then there is only one."""
    books = library.scan_library(current_library_folder(), use_cache=True)
    this = [{**library.read_book_metadata(path), "key": library.book_key_for(library.read_book_metadata(path)), "club_id": None}]
    for offer in club.offers(books):
        if not club.participants(offer["club_id"]).issuperset(picked):
            continue
        file = club.book_file(offer["club_id"])
        if file and _club_copies(file, this) and library.same_text(path, file):
            return offer["club_id"]
    return None


def _club_later():
    """The clubs this reader said "Not now" to. They stay in the Club tab."""
    try:
        return set(json.loads((CONFIG_DIR / "club-later.json").read_text(encoding="utf-8")))
    except (OSError, ValueError, TypeError):
        return set()


@app.route("/api/club/<club_id>/later", methods=["POST"])
def club_not_now(club_id):
    if not request.is_json:
        return jsonify({"ok": False, "error": "JSON request required"}), 415
    if club.book_file(club_id) is None or not club.is_invited(club_id):
        abort(404)
    _no_notice(club_id)
    return jsonify({"ok": True})


def _no_notice(club_id):
    with _club_progress_lock:
        shared._write_json(CONFIG_DIR / "club-later.json", sorted(_club_later() | {club_id}))


@app.route("/api/book/<book_id>/club/leave", methods=["POST"])
def leave_club(book_id):
    """Stop reading a book along. The book stays, with its place and
    highlights; the others no longer see those, nor this reader theirs."""
    if not request.is_json:
        return jsonify({"ok": False, "error": "JSON request required"}), 415
    if not club.enabled():
        abort(404)
    try:
        path, book = _book_path_by_id(book_id)
    except (FileNotFoundError, ValueError):
        return jsonify({"ok": False, "error": "Book not found"}), 404
    if book.get("club_id"):
        try:
            _no_notice(book["club_id"])  # it can be joined again, from the tab
            library.remove_club_id(path)
            with _club_progress_lock:
                club.withdraw_invitations(book["club_id"])
        except Exception as e:
            return jsonify({"ok": False, "error": _write_problem(e) or str(e)}), 500
    books = library.refresh_library(current_library_folder())
    _club_publish(books)
    _shared_publish(books)
    try:
        _club_journal_state()  # takes this reader's highlights back at once
    except OSError as e:
        app.logger.warning("book club: could not take highlights back yet: %s", e)
    return jsonify({"ok": True})


@app.route("/api/club/<club_id>/cover")
def club_cover(club_id):
    if club.book_file(club_id) is None or not club.is_invited(club_id):
        abort(404)
    return _cover_of_file(club.book_file(club_id))


@app.route("/api/club/<club_id>/join", methods=["POST"])
def join_club(club_id):
    """Read a club book along, starting now: it goes to In Progress. The
    reader's own copy joins as it is: only its details gain a tag, so its places
    and highlights stay valid."""
    if not request.is_json:
        return jsonify({"ok": False, "error": "JSON request required"}), 415
    root = current_library_folder()
    with _upload_lock:
        src = club.book_file(club_id)
        books = library.refresh_library(root)
        if any(b.get("club_id") == club_id for b in books):
            return jsonify({"ok": True})
        if src is None or library.read_club_id(src) != club_id:
            return jsonify({"ok": False, "error": "Nobody is reading this book in the club any more."}), 404
        if not club.is_invited(club_id):
            return jsonify({"ok": False, "error": "You're not invited to read this book any more."}), 404
        own = _club_copies(src, books)
        same = [b for b in own if library.same_text(library.resolve_book_path(root, b["path"]), src)]
        if own and not same:
            return jsonify({"ok": False, "error":
                            f"Your copy of \u201c{own[0]['title']}\u201d is a different edition, so your places wouldn't match. "
                            "To join, delete your copy first. Its place doesn't carry over."}), 409
        try:
            if same:
                # With two copies, the one read last.
                places = progress.load_progress().get("books", {})
                book = max(same, key=lambda b: str((places.get(b["id"]) or {}).get("last_opened") or ""))
                library.write_club_id(library.resolve_book_path(root, book["path"]), club_id)
            else:
                dest = _library_destination_for(src)
                dest.parent.mkdir(parents=True, exist_ok=True)
                # The library may be synced to a reader, so the file must
                # appear there whole.
                tmp = dest.with_name(f".{uuid.uuid4().hex}.part")
                try:
                    shutil.copyfile(src, tmp)
                    os.replace(tmp, dest)
                finally:
                    tmp.unlink(missing_ok=True)
        except Exception as e:
            return jsonify({"ok": False, "error": _write_problem(e) or str(e)}), 500
    books = library.refresh_library(root)
    try:
        for book in books:
            if book.get("club_id") == club_id:
                progress.take_up(book["id"])
    except progress.ProgressUnavailable as e:
        # Joined all the same, and on its shelf.
        app.logger.error("%s: %s", e, e.__cause__)
    _club_publish(books)
    _shared_publish(books)
    return jsonify({"ok": True})


def _is_club_book(book_id):
    try:
        return bool(library.find_book_by_id(current_library_folder(), book_id).get("club_id"))
    except FileNotFoundError:
        return False


@app.route("/api/club")
def club_state():
    if not club.enabled():
        return jsonify({"enabled": False})
    _club_publish()
    data = club.state()
    books = library.scan_library(current_library_folder(), use_cache=True)
    later = _club_later()
    data["offers"] = [{**o, "have": bool(_club_copies(club.book_file(o["club_id"]), books)), "later": o["club_id"] in later}
                      for o in club.offers(books) if club.book_file(o["club_id"])]
    # Which local book is which club book, so the app can badge its cards.
    data["local"] = {b["club_id"]: b["id"] for b in books if b.get("club_id")}
    return jsonify(data)


@app.route("/api/book/<book_id>/club/positions")
def book_club_positions(book_id):
    positions = []
    if club.enabled():
        try:
            book = library.find_book_by_id(current_library_folder(), book_id)
        except FileNotFoundError:
            return jsonify({"ok": False, "error": "Book not found"}), 404
        if book.get("club_id"):
            positions = club.reader_positions(book["club_id"])
    response = jsonify({"positions": positions})
    response.headers["Cache-Control"] = "no-store"
    return response


@app.route("/api/book/<book_id>/club", methods=["POST"])
def add_book_to_club(book_id):
    """Choose who to read a book in the library with. For a club book this
    replaces the invitations nobody has answered yet; an empty list takes them
    back."""
    if not request.is_json:
        return jsonify({"ok": False, "error": "JSON request required"}), 415
    value = (request.get_json(silent=True) or {}).get("members")
    picked, problem = _club_picked(value)
    try:
        path, book = _book_path_by_id(book_id)
    except (FileNotFoundError, ValueError):
        return jsonify({"ok": False, "error": "Book not found"}), 404
    club_id = book.get("club_id")
    if problem and not (club.enabled() and club_id and value == []):
        return jsonify({"ok": False, "error": problem}), 400
    if club_id and not club.may_invite(club_id):
        return jsonify({"ok": False, "error": "Only the person who invited you can invite others to this book"}), 403
    try:
        if club_id:
            _club_invite(club_id, picked)
        else:
            # Only the OPF changes: the spine, and so every saved position and
            # passage in this book, stays valid.
            _start_club(path, picked)
    except Exception as e:
        return jsonify({"ok": False, "error": _write_problem(e) or str(e)}), 500
    books = library.refresh_library(current_library_folder())
    _club_publish(books)
    # Joining changed the file, and Shared must not hand out the old one.
    _shared_publish(books)
    return jsonify({"ok": True, "asked": [club.display_name(m) for m in picked]})


def _club_loop():
    # Positions synced from the reader should turn up without anyone opening
    # the app first.
    last_seen = None
    ticks = 0
    while True:
        ticks += 1
        try:
            # Only republish when progress.json moved; a rescan otherwise
            # re-reads every EPUB in the library for nothing.
            try:
                seen = progress.PROGRESS_PATH.stat().st_mtime_ns
            except OSError:
                seen = 0
            # Every ten minutes regardless, to follow changes made on disk.
            if seen != last_seen or ticks % 10 == 0:
                _club_publish()
                last_seen = seen
            with _club_journal_lock:
                books = library.scan_library(current_library_folder(), use_cache=True)
                club.publish_journal(books, journal.store.all("passages"))
        except Exception as e:
            app.logger.warning("book club: %s", e)
        time.sleep(60)


_runtime_lock = threading.Lock()
_runtime_started = False


def _warm_library():
    folder = current_library_folder()
    try:
        progress.follow_books(library.scan_library(folder, use_cache=True))
    except progress.ProgressUnavailable as e:
        app.logger.error("%s", e)
    library.warm_cover_cache(folder, CONFIG_DIR / "cover-cache")


def initialize_runtime():
    global _runtime_started
    with _runtime_lock:
        if _runtime_started:
            return
        _runtime_started = True
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    Path(current_staging_folder()).mkdir(parents=True, exist_ok=True)
    if HAS_IRC:
        irc.client.start_background()
    threading.Thread(target=_warm_library, daemon=True).start()
    if club.enabled():
        threading.Thread(target=_club_loop, daemon=True).start()


if __name__ == "__main__":
    initialize_runtime()
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", "8765")), threaded=True)
