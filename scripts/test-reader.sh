#!/usr/bin/env bash
# Reader-side browser tests. No container needed (nothing here depends on the
# response headers the Dockerfile adds), so run the app directly and keep it
# quick. Takes one or more test file names from tests/browser/.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
PORT="${HONLIB_TEST_PORT:-8878}"
BASE_URL="${HONLIB_BASE_URL:-http://127.0.0.1:${PORT}}"
PYTHON="${PYTHON:-python3}"
SERVER_PID=""

[ "$#" -gt 0 ] || { echo "usage: $(basename "$0") TEST.mjs [TEST.mjs...]" >&2; exit 2; }

cleanup() {
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null || true
  rm -rf "$TMP"
}
trap cleanup EXIT INT TERM

mkdir -p "$TMP/books" "$TMP/config" "$TMP/staging"
"$PYTHON" "$ROOT/tests/fixtures/make_split_chapter_epub.py" \
  "$TMP/books/split-chapter-test.epub"
# The journal tests need more than one book: a two-volume series by a second
# author. Opt-in, because the reader tests above assume a one-book library.
if [ -n "${HONLIB_TEST_SERIES:-}" ]; then
  "$PYTHON" "$ROOT/tests/fixtures/make_split_chapter_epub.py" \
    "$TMP/books/Wayfarers/01 - First Volume.epub" --title "First Volume" \
    --author "Ann Author" --identifier "urn:uuid:honlib-wayfarers-1" \
    --series "Wayfarers" --series-index 1
  "$PYTHON" "$ROOT/tests/fixtures/make_split_chapter_epub.py" \
    "$TMP/books/Wayfarers/02 - Second Volume.epub" --title "Second Volume" \
    --author "Ann Author" --identifier "urn:uuid:honlib-wayfarers-2" \
    --series "Wayfarers" --series-index 2
fi

# Shared needs a second person on the server, who has two books to show.
if [ -n "${HONLIB_TEST_SHARED:-}" ]; then
  mkdir -p "$TMP/sam"
  for title in "Sam's First" "Sam's Second"; do
    "$PYTHON" "$ROOT/tests/fixtures/make_split_chapter_epub.py" "$TMP/sam/$title.epub" \
      --title "$title" --author "Bea Writer" --identifier "urn:test:$title"
  done
  export EBOOK_LIB_SHARED_DIR="$TMP/shared"
  PYTHONPATH="$ROOT" EBOOK_LIB_MEMBER=sam "$PYTHON" -c "
import library, shared
shared.publish(library.scan_library('$TMP/sam'), {'on': True, 'books': [], 'series': []}, lambda b: library.resolve_book_path('$TMP/sam', b['path']))
"
  export EBOOK_LIB_MEMBER=alex
fi

# The club needs a second member, Sam, who invites us to two books: one we have
# too. A third, Kim, is there to be picked, or not.
if [ -n "${HONLIB_TEST_CLUB:-}" ]; then
  mkdir -p "$TMP/sam"
  cp "$TMP/books/split-chapter-test.epub" "$TMP/sam/Same.epub"
  "$PYTHON" "$ROOT/tests/fixtures/make_split_chapter_epub.py" "$TMP/sam/Other.epub" \
    --title "Sam's Pick" --author "Bea Writer" --identifier "urn:test:pick"
  export EBOOK_LIB_CLUB_DIR="$TMP/club"
  PYTHONPATH="$ROOT" EBOOK_LIB_MEMBER=sam "$PYTHON" -c "
import club, library
for name in ('Same', 'Other'):
    club_id = club.new_club_id()
    library.write_club_id('$TMP/sam/%s.epub' % name, club_id)
    club.invite(club_id, ['alex'])
club._write_json(club.CLUB_DIR / 'progress' / 'kim.json', {'member': 'kim', 'books': {}})
club.publish_progress(library.scan_library('$TMP/sam'), {}, lambda b: library.resolve_book_path('$TMP/sam', b['path']))
"
  export EBOOK_LIB_MEMBER=alex
fi

PYTHONPATH="$ROOT" \
EBOOK_LIB_CROSSPOINT_SYNC_USERNAME="reader" \
EBOOK_LIB_CROSSPOINT_SYNC_PASSWORD="test-only" \
EBOOK_LIB_NO_PASSWORD="${HONLIB_TEST_NO_PASSWORD-1}" \
EBOOK_LIB_CONFIG_DIR="$TMP/config" \
EBOOK_LIB_FOLDER="$TMP/books" \
EBOOK_LIB_STAGING="$TMP/staging" \
EBOOK_LIB_JOURNAL_DIR="$TMP/journal" \
  "$PYTHON" -c "
import app
app.app.run(host='127.0.0.1', port=${PORT}, use_reloader=False)
" >"$TMP/server.log" 2>&1 &
SERVER_PID=$!

for _ in {1..30}; do
  if curl --fail --silent "${BASE_URL}/login" >/dev/null; then
    for test in "$@"; do
      # Each browser file expects to start with no saved reading position.
      rm "$TMP/config/progress.json" 2>/dev/null || true
      HONLIB_BASE_URL="${BASE_URL}" node "$ROOT/tests/browser/$test"
    done
    exit
  fi
  sleep 1
done

cat "$TMP/server.log"
echo "HonLib test server did not become ready" >&2
exit 1
