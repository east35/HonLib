![HonLib logo](static/img/honlib-logo.png)

# HonLib

A self-hosted ebook library and reader you run with Docker. Browse your epub
collection in the browser, read in a clean paginated reader
([foliate-js](https://github.com/johnfactotum/foliate-js)) with themes, fonts,
tap-to-define dictionary lookup, bookmarks, highlights collected into journals,
and progress that syncs across devices.

Licensed [AGPL-3.0](LICENSE).

Dictionary entries are sourced from Wiktionary via [FreeDictionaryAPI.com](https://freedictionaryapi.com/)
under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The reader links each entry to its Wiktionary source.

## Why HonLib

I wanted off the Kindle ecosystem — no proprietary formats, no vendor lock-in,
just my books, accessible from any device.

I tried KOReader first. It's powerful, but it's built for people who want to
tune every setting. I just wanted to read. So HonLib is the opposite bet: a
simple, self-hosted library and reader that works the same everywhere.

HonLib doesn't sync your books — that's not its job. Point it at a local
folder and it reads from disk; keeping that folder up to date is whatever
syncing tool you already use (Syncthing, Dropbox, a NAS share, whatever).
HonLib just notices when the files are there. What it does carry between
devices is what you do with the books: your place, your bookmarks, and your
highlights and journals. The companion
[Android reader](https://github.com/east35/lib-sdk) takes the same posture on
the device side: read from local storage if the file is present, fall back to
the server otherwise.

### Typography, not settings

I don't want to dial in font sizes, line heights, or margins by hand — and I
don't think you should have to either. Instead of a settings panel full of
sliders and numeric inputs, HonLib gives you a simple **+ / −** to bump text
size up or down, and handles everything else for you based on a few fixed
typographic principles:

- **45–75 characters per line** — the established readable range; text never
  sprawls or cramps regardless of screen size or text size
- **150% paragraph spacing** — consistent vertical rhythm without manual tuning
- **Two reading modes**, not infinite font knobs:
  - **Constrained** — fixed-width column, paginated, the closest thing to a
    printed page
  - **Adaptive** — reflows to the viewport, for whatever device you're holding

On a wide device, the reader's spread button adds a second page when the device
is turned to landscape and returns to one page in portrait. HonLib does not lock
or rotate the screen itself. Constrained and adaptive sizing continue to apply
to each page in the spread, so the view does not inherit the oversized margins
common to print-like two-page readers.

The goal is that the typography just works, the same way it would in a
well-set book. You choose a font, the text size, a light or dark page, and how
often an e-ink screen refreshes. Line length and spacing follow the size by
themselves, so there is no line-height or margin setting to tune.

### Chapter and book progress

By default the thin bar at the bottom of the reader shows **progress through the
current chapter**: 100% means the end of the chapter, and the bar starts again
in the next one. That gives useful feedback on a slow e-ink page turn, where a
whole-book bar barely moves. Tap the bottom right corner to switch between the
chapter and the whole book, each with no figure, a percentage or the time left.
The bar itself can be turned off in the reading menu. Library shelving ("In
Progress" / "Complete") uses overall book percentage.

### Built for e-ink, EPUB only

The stark, high-contrast, brutalist look isn't an aesthetic flex — it's there
because HonLib is built to be read on e-ink. Heavy borders, flat black-on-white
panels, and no gradients or shadows are what render crisply on a slow refresh
display. It looks fine in a normal browser too, but the design is tuned for the
screens that benefit most.

HonLib **only supports EPUB**. No PDF, no MOBI, no AZW, no CBZ/CBR. If you
want any of those, convert them first (Calibre handles it) or use a different
reader. Keeping the format surface small is what makes the typography and the
reader behavior consistent.

## Features

- **Library** — cover grid or table view, search, sort, filter, and permanently
  delete unwanted EPUBs without visiting the NAS filesystem.
- **Add books** — upload EPUBs from any device. They wait in staging, where you can
  correct the details and cover before importing.
- **Reader** — paginated reading with adjustable fonts (incl. dyslexia-friendly
  faces like Atkinson Hyperlegible), light and dark themes tuned for e-ink, and tap-a-word dictionary lookups.
- **Progress sync** — your place in each book follows you between devices.
- **CrossPoint e-readers** — an e-reader running CrossPoint can download books
  from HonLib and exchange reading places with it (see [below](#crosspoint-e-readers)).
- **Bookmarks** — save exact page positions and return to them from the reader's
  Chapters / Bookmarks view.
- **Highlights and journals** — highlight or underline a passage and it lands in
  a journal that collects across books, series and authors, with notes, tags,
  search and Markdown export (see [Highlights and journals](#highlights-and-journals)).
- **Installable** — works as a PWA you can add to a phone or tablet home screen.
- **Plugin-friendly** — optional acquisition and Android wrapper modules can be
  added as git submodules (see [Optional modules](#optional-modules)).

## Requirements

- [Docker](https://docs.docker.com/get-docker/) with Docker Compose 2.24 or newer.
- Some `.epub` files. The app reads epubs; it does not require any particular
  folder layout.

## Quick start

```sh
git clone <this-repo> HonLib
cd HonLib
git submodule update --init static/vendor/foliate-js
docker compose up -d --build
```

Open **http://localhost:8781** (or `http://<host-ip>:8781` from another device
on your network). The first time, it asks you to choose a password.

By default the app stores everything next to the compose file:

- `./data/books`   — your library; drop `.epub` files here
- `./data/staging` — books you have added but not imported yet
- `./data/journal` — highlights, notes and journals (keep this!)
- `./config`       — secret key, reading progress, and caches (keep this!)

To point at an existing library folder, copy `.env.example` to `.env` and set
`EBOOK_LIB_BOOKS_DIR`.

### How the library is organized

HonLib finds every EPUB in the books folder, however the folders are arranged.
**Shelves come from the details inside each book, not from folder names:**

- Sorted by **Series**, each series is a shelf in reading order, and books
  without one are together under **Standalone**.
- Sorted by **Author**, each author is a shelf. A book by two authors is on both.
- **Title** groups by first letter, and **Genre** by the subject in the EPUB.

Importing puts a book in a folder for its series, with its number first, or in
one for its author when it has no series. Files you put in the books folder yourself stay where they are. You can
move or rename them later: your place, bookmarks and highlights stay with the
book, as long as the library doesn't hold a second copy of it.

**Not reading**, in the options of a book you've started, takes it out of **In
Progress** without losing your place, bookmarks or highlights. It stays on its
shelf. Open it to read on from where you left off, or choose **Back to In
Progress**.

### Adding books

**+** at the top of the library takes EPUB files from the device you're on.
New books go to **Staging**. There you can correct the title, author, series and cover, then import the book or discard
it. HonLib asks first when you already have that book. You can also copy files
straight into the books folder and tap refresh.

Correct the details before importing. HonLib doesn't change them afterwards, but
an EPUB editor such as [Calibre](https://calibre-ebook.com) can.

## Highlights and journals

Select a phrase while reading and an annotation bar offers **Highlight**,
**Underline**, **Add tag** and **Add note**. Select a single word and you get
its definition as before, with a **Save** button. Either way the passage is
saved the moment you make it. Tap a mark later and it shows you the passage and
its note, with **View in journal** (the journal opens over the page, on that
passage) and **Edit annotation** (the tools, to restyle, retag or delete it).

The bar sits beside what you are marking: just over the selection, or under it
where there is no room above. With text selected, tap a word to end the
selection there (further on to stretch it, inside it to cut it short), tap a
word before it to start it there, or drag either end. On a touchscreen the
reader does the selecting itself: press-and-hold a word, and drag on from there
to stretch it. The system's handles and its Copy / Share / Select all bar never
appear, so nothing sits on top of the annotation bar. **Cancel**, or a tap off
the text, lets the selection go.

The page never turns under a selection. When a passage runs past the foot of
the page, select to the end of the page and the bar offers **Continue on next
page**; the page turns, and a tap on the passage's last word finishes it.

- **Styles** — a passage can have a highlight colour (yellow, green, blue, pink,
  orange), an underline style (solid, dashed, dotted, wavy, double), or both.
  Colours are true colours on every device, and every swatch and every saved
  passage also carries its colour's name, so nothing depends on telling tints
  apart on a grayscale screen.
- **Journals** — a journal sits on the home page like a book, but opens as a
  list of passages you can search and filter. On each passage, tap the quote to
  change its style, the note to edit it, a tag to remove it, and **Add Tag** or
  **Add Note** where one would be; the **⋯** menu has the rest (add to
  clipboard, view in book, remove from journal, delete). Each journal has *sources*: single
  books, whole series, or whole authors (series and authors include books you
  add later). A highlight goes into every journal that covers its book, and
  any one passage can then be kept out of a journal or put into another
  (**Journals** on its sheet in the reader, **Choose journals** in its menu in a
  journal). The
  first highlight you ever make creates "My First Journal"; a highlight in a
  book no journal covers is saved and you're offered a journal for it, or it
  waits in **Unfiled**.
- **Passages keep themselves** — each one carries its text, your note and tags,
  and a snapshot of where it came from, so it survives the book being deleted.
  A passage whose book is still in the library but no longer a source of the
  journal is marked *Source off*; one whose book is gone is marked *Book
  missing*.
- **Between journal and book** — *View in book* opens the book at the passage
  without touching your saved place or finished status; *Back to journal* and
  *Go to my place* take you out. From inside a book, the **Passages** tab (beside
  Chapters and Bookmarks) lists this book's passages or the whole journal.
- **Export** — journal settings can download the journal as Markdown.

### Where annotations live

One small JSON file per passage and per journal, under `EBOOK_LIB_JOURNAL_DIR`
(`./data/journal` by default). Nothing is written into an EPUB or into the
books folder.

```
data/journal/
├── journals/<journal-id>.json
└── passages/<passage-id>.json
```

Devices send each change to the server as they make it, and an open journal
checks for changes every few seconds, so a passage captured on an e-reader
shows up on a tablet within moments. Two devices changing the same passage are
settled by whichever change is newer; changes to different passages never
conflict. A delete is recorded as a marker in the file rather than by removing
it, which is how other devices learn of it.

Syncthing is not required, but the folder is safe to sync with it as a second
route: files that appear or change there are picked up, and a Syncthing
conflict copy is settled by the same newest-wins rule. A search index is kept
in the config folder (`journal-index.sqlite`); it is rebuilt from the files and
can be deleted at any time.

## Configuration

Settings go in a file called `.env`, next to `docker-compose.yml`. Copy
`.env.example`, which explains each one, then run `docker compose up -d` after
every change. The most common ones:

| Variable                  | Default          | Purpose                                          |
| ------------------------- | ---------------- | ------------------------------------------------ |
| `EBOOK_LIB_BOOKS_DIR`     | `./data/books`   | Host folder holding your epubs                   |
| `EBOOK_LIB_STAGING_DIR`   | `./data/staging` | Where new books wait before import               |
| `EBOOK_LIB_JOURNAL_DIR`   | `./data/journal` | Where highlights, notes and journals are stored  |
| `EBOOK_LIB_PASSWORD`      | _(empty)_        | Use this password instead of the one chosen on first open |
| `EBOOK_LIB_USERNAME`      | _(empty)_        | Optional username for login                      |
| `EBOOK_LIB_NO_PASSWORD`   | _(empty)_        | Set to `1` to run a new copy without a password (trusted network only) |
| `EBOOK_LIB_COOKIE_SECURE` | _(empty)_        | Set to `1` only when served entirely over HTTPS  |
| `EBOOK_LIB_VISITOR_HEADER` | _(empty)_       | Behind a reverse proxy, the header that holds the visitor's address; see below |
| `EBOOK_LIB_CROSSPOINT_SYNC_USERNAME` | _(empty)_ | User name for a CrossPoint e-reader (downloads and places); needs the password too |
| `EBOOK_LIB_CROSSPOINT_SYNC_PASSWORD` | _(empty)_ | Its password; never reuse your HonLib login password |
| `EBOOK_LIB_CLUB_DIR`      | _(empty)_        | Shared book club folder on the host; see below   |
| `EBOOK_LIB_MEMBER`        | _(empty)_        | This instance's name for the book club and Shared, e.g. `alex` |
| `EBOOK_LIB_SHARED_DIR`    | _(empty)_        | Folder on the host where instances show each other their books; see below |
| `PUID`, `PGID`            | `1000`           | User and group on the host that HonLib runs as   |

HonLib needs to write to the books folder to import and delete. Set `PUID` and
`PGID` to that folder's owner (`id -u` and `id -g` show yours). When it can't
write to a folder, the app says which. Files that an older version
created as root are handed to that user on the next start.

The host port is set in `docker-compose.yml` (`8781:8765`) — change the left
number if `8781` is taken.

### Security note

A new copy asks for a password before anything else works. Open it yourself
right after installing: whoever opens it first chooses the password. **Sign
out** and **Change password** are in the menu. After five wrong passwords in a
row, further tries from the same address have to wait, up to five minutes.

Changing the password or user name signs every device out. If you forget the
password, set `EBOOK_LIB_PASSWORD` in `.env` and run `docker compose up -d`.

A copy installed before this existed keeps working as it was, so if it had no
password it still has none. Set `EBOOK_LIB_PASSWORD` before exposing it beyond
your home network. Only set `EBOOK_LIB_COOKIE_SECURE=1` when every entry point
is HTTPS (e.g. behind a reverse proxy with TLS). Behind a reverse proxy all
visitors share one address, so they also share the wait after wrong passwords.
To tell them apart, set `EBOOK_LIB_VISITOR_HEADER` to the header the proxy puts
the visitor's address in: `CF-Connecting-IP` for a Cloudflare tunnel,
`X-Forwarded-For` for most others. Do this only when the proxy is the one way
in, because anyone who gets around it could make the header up.

### CrossPoint e-readers

An e-reader running [CrossPoint](https://crosspointreader.com/), such as an
XTEINK, can download books straight from HonLib and exchange reading places
with it. Both are off until you turn them on:

1. Set `EBOOK_LIB_CROSSPOINT_SYNC_USERNAME` and
   `EBOOK_LIB_CROSSPOINT_SYNC_PASSWORD` in `.env`, then run
   `docker compose up -d --build`. Choose a strong password that you use nowhere
   else: it lets an e-reader download every book in this library.
2. In HonLib, open the menu and choose **E-reader**. It shows the addresses and
   user name to enter below.

**Download books.** On the e-reader, open **Settings → Connectivity → OPDS
Servers → Add Server**. Enter the catalog address, which is your HonLib address
followed by `/opds`, and the user name and password from `.env`. Then open **File
Transfer → OPDS Browser** to browse by newest, title, author or series, or to
search. The e-reader gets the exact file HonLib holds and can't change the
library. Other reading apps that support OPDS 1.2 with a password (HTTP Basic)
should be able to use the same address.

**Sync places.** Open **Settings → Connectivity → CrossPoint Sync** and enter the
same user name and password. Set **Server Type** to **KoSync** and **Sync Server
URL** to your HonLib address, such as `http://192.168.1.10:8781`. Use
**Authenticate** to check the connection. With a book open, choose **Sync
Progress**, then **Apply Remote** to continue from HonLib or **Upload Local** to
send your place to it. **Sync Behavior → Ask every time** shows both choices.

The e-reader must be able to reach HonLib. Use an HTTPS address outside a trusted
home network, because the catalog sends the password with each request.

Places sync only when both sides hold the same, unmodified EPUB. A book
downloaded from the catalog is. If you copy one over yourself, don't use the
upload option that optimizes it. HonLib accepts both CrossPoint's binary and
filename book matching; binary is safer, and works whatever the e-reader names
the file. When an exact position can't be translated, the overall percentage is
used and the landing spot may be approximate.

### Book club

HonLib instances on the same server can read books together. Choose **Read
with** in a book's options and pick who to invite, or tick their names when
importing. Only the people you pick are asked; nobody else is shown the book or
who reads it. They get a notice in their library the next time they open it, and
can **Join** or say **Not now**. Either way the book stays in the **Club** tab of
**Add books** until they join, and nothing arrives on their shelves before that.
Once they join, the book is under **In Progress**, ready to open.

**Change who's invited**, in the book's options, invites more people or takes
back an invitation nobody has answered. Only whoever sent the invitations can do
that. If they leave, or nobody has sent any, any reader of the book can.

Someone who already has the book joins with their own copy: it stays where it
is, with its place and highlights. If theirs is a different edition the places
wouldn't match, so they are told to delete it first. Adding a club book from
**Shared** gives you the book without joining.

**Leave Book Club**, in the book's options, stops the sharing both ways. The
book stays with its place and highlights, and can be joined again from the
**Club** tab. If nobody else had joined, the invitations are taken back.

Club books get a **Club** badge, and their book menu shows where each of you
is, by chapter. When one of you gets two or more chapters ahead, a banner at the
top of the library nudges you back together. A partner who is ahead is shown by
distance, never by chapter title, so nothing is spoiled.

To enable it, give each copy the same folder and their own name, each in its
own `.env`:

```sh
EBOOK_LIB_CLUB_DIR=/srv/honlib-club   # a folder on the server
EBOOK_LIB_MEMBER=alex                 # each copy its own name
```

That folder holds small JSON files and one file of each club book, for others to
join with. Keep it outside every library folder, so nothing in it is synced to a
reader. The copies may run as different users, so every user on that server
can write to it. A series of club books is one club; a club book with no series
is a club on its own.

Each club book also has a **Club Journal**, opened from its menu or with the
other journals. It shows every reader's highlights, notes and tags from that
book, and the others' highlights are marked in the pages too. Everything
you highlight in a club book is shared this way, including highlights made
before the book joined the club. Only the person who made one can change it.

### Shared

Several copies of HonLib on one server can show each other their books. **Add
books** then has a **Shared** tab with every book on the server that you don't
have yet, each once, and who requested it. **Add** puts a book on your own shelves. From then on it is
yours: it stays when the other person deletes theirs, and places, highlights
and journals are never shared this way.

```sh
EBOOK_LIB_SHARED_DIR=/srv/honlib-shared   # the same folder for every copy
EBOOK_LIB_MEMBER=alex                     # each copy its own name
```

Nothing is shown to anyone until you choose **Turn on Shared** in that tab, and
whoever hasn't turned it on doesn't see the others' books either. **Keep
private**, in a book's options and when importing one, hides a book or a whole
series. It doesn't take a book back from someone who already added it.

Each copy writes only its own part of that folder and reads the others'. On
btrfs or XFS, with the library on the same filesystem, the files in it take no
extra space. Keep the folder outside every library.

## Optional modules

HonLib ships intentionally light. Optional components are tracked as git
submodules so the core web app remains usable without checking them out.

The core renderer, [foliate-js](https://github.com/johnfactotum/foliate-js),
is also pinned as a submodule at `static/vendor/foliate-js`. Unlike the optional
components below, it must be initialized before building:

```sh
git submodule update --init static/vendor/foliate-js
```

### Acquisition plugin (`acquisition/irc/`)

Not part of the standard install. If a Python package exists at
`acquisition/irc/` exposing a `client` object **and** `EBOOK_LIB_IRC=1` is set,
HonLib exposes the search UI and the `/api/irc/*` endpoints. Otherwise it is
never started, those endpoints return 503 and the UI is hidden. The contract:

```python
# acquisition/irc/__init__.py
class _Client:
    def status(self) -> dict: ...
    def search(self, query: str, *, log, stop) -> list[dict]: ...
    def download(self, result: dict, dest: str, *, log, stop) -> Path: ...
    def start_background(self) -> None: ...

client = _Client()
```

The official plugin is maintained separately and pinned here as a submodule:

```sh
git submodule update --init --checkout acquisition/irc
echo "EBOOK_LIB_IRC=1" >> .env
docker compose up -d --build
```

Once turned on, it connects to its chat server at every start. Copies that had
the plugin before this setting existed need to set it once.

The plugin currently has no additional Python dependencies.

### Android wrapper (`android/`)

A native Android reader is tracked as a submodule at `android/`, sourced from
[east35/lib-sdk](https://github.com/east35/lib-sdk). Pull it with the rest of
the project:

```sh
git clone --recurse-submodules <this-repo> HonLib
# or, after a plain clone:
git submodule update --init --recursive
```

See `android/README.md` for build instructions. The web app works fine without
it.

## Updating

```sh
git pull
git submodule update --init --recursive
docker compose up -d --build
```

Your library, your journals and `./config` are untouched by rebuilds.

If you run HonLib from your own compose file rather than the one in this repo,
add the journal volume to it (`<host folder>:/data/journal`, with
`EBOOK_LIB_JOURNAL_DIR=/data/journal`). Without it, annotations are kept in the
config volume under `journal/` so that a rebuild cannot lose them.

## Backup

Back up three things:

- your books folder (`./data/books` or your `EBOOK_LIB_BOOKS_DIR`)
- your journal folder (`./data/journal` or your `EBOOK_LIB_JOURNAL_DIR`)
- `./config` (holds the secret key and reading progress)

## Bundled fonts

The reader ships with [Literata](https://fonts.google.com/specimen/Literata)
(default), Vollkorn, Atkinson Hyperlegible, and Nunito — all
under SIL Open Font License.

## Tech

Flask behind a single Gunicorn worker with threads, with a vanilla-JS frontend using
[foliate-js](https://github.com/johnfactotum/foliate-js) for rendering.
Foliate is pinned to an exact commit rather than following its moving `main`
branch. Everything is baked into the Docker image at build time.

### Scripted EPUB security test

The browser regression test generates an EPUB containing a harmless script
probe, opens it through HonLib in Chromium and WebKit, and verifies CSP blocks
it. A CSP-stripped negative control must execute the same probe.

```sh
npm install
npx playwright install chromium webkit
npm run test:scripted-epub
```

### Reader and journal tests

The reader's position tracking and the annotation features are tested the same
way, against a throwaway library of generated EPUBs:

```sh
pip install -r requirements.txt
npm run test:reader
npm run test:journal
```
