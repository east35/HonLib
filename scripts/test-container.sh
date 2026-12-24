#!/usr/bin/env bash
# Build the image and start it with docker-compose.yml: settings in .env arrive,
# HonLib runs as PUID and PGID, and files left by root are handed over.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
IMAGE=honlib-container-test
PORT="${HONLIB_TEST_PORT:-8878}"

compose() {
  docker compose --project-name "honlib-test-$$" --project-directory "$TMP" \
    -f "$ROOT/docker-compose.yml" -f "$TMP/test.yml" "$@"
}
as_root() { docker run --rm --entrypoint sh -v "$TMP:/t" "$IMAGE" -c "$1"; }
cleanup() {
  compose down >/dev/null 2>&1 || true
  as_root "rm -rf /t/data /t/config /t/club" >/dev/null 2>&1 || true
  rm -rf "$TMP"
}
trap cleanup EXIT INT TERM
is() { [ "$2" = "$3" ] || { echo "FAILED: $1: expected '$3', got '$2'" >&2; compose logs >&2 || true; exit 1; }; echo "ok: $1"; }

docker build -t "$IMAGE" "$ROOT"
cat > "$TMP/test.yml" <<YAML
services:
  honlib:
    build: !reset null
    image: $IMAGE
    container_name: honlib-test-$$
    restart: "no"
    ports: !override ["127.0.0.1:$PORT:8765"]
YAML
cat > "$TMP/.env" <<ENV
PUID=1234
PGID=1235
EBOOK_LIB_NO_PASSWORD=1
EBOOK_LIB_CLUB_DIR=$TMP/club
EBOOK_LIB_MEMBER=alex
EBOOK_LIB_IRC_NICK=from-the-file
ENV
# What a copy that ran as root leaves behind, and a file that is someone else's.
as_root "mkdir -p /t/config /t/club /t/data/books/Author /t/data/staging /t/data/journal
  echo '{\"books\":{}}' > /t/config/progress.json; touch /t/data/books/Author/theirs; chown 4321:4321 /t/data/books/Author/theirs"

compose up -d
for _ in {1..30}; do
  curl --fail --silent "http://127.0.0.1:$PORT/api/library" >/dev/null && break
  sleep 1
done
curl --fail --silent --show-error "http://127.0.0.1:$PORT/api/library" >/dev/null || { compose logs; exit 1; }

is "HonLib runs as PUID and PGID" "$(compose exec -T honlib sh -c 'grep -E "^(Uid|Gid|Groups)" /proc/1/status | tr -s "\t " " " | tr "\n" ";"')" \
  "Uid: 1234 1234 1234 1234;Gid: 1235 1235 1235 1235;Groups: ;"
is "root's files are handed over" "$(as_root 'stat -c %u:%g /t/config/progress.json /t/data/books/Author | sort -u')" "1234:1235"
is "other people's files are left alone" "$(as_root 'stat -c %u:%g /t/data/books/Author/theirs')" "4321:4321"
is "the club folder and name arrive" "$(as_root 'stat -c %u /t/club/progress/alex.json')" "1234"
is "a setting compose doesn't name arrives" "$(compose exec -T honlib printenv EBOOK_LIB_IRC_NICK)" "from-the-file"
is "folders inside the container are fixed" "$(compose exec -T honlib printenv EBOOK_LIB_CLUB_DIR EBOOK_LIB_FOLDER | tr '\n' ' ')" "/data/club /data/books "

# A second club copy that runs as someone else leaves a file in alex's inbox.
docker run --rm -e PUID=2234 -e EBOOK_LIB_CLUB_DIR=/data/club -e EBOOK_LIB_MEMBER=sam -v "$TMP/club:/data/club" "$IMAGE" python -c '
import club
club.publish_progress([], {}, None)
club._write_json(club.CLUB_DIR / "journals" / "sam.json", {})
club._shared_folder(club.CLUB_DIR / "inbox" / "alex")
(club.CLUB_DIR / "inbox" / "alex" / "x.epub").write_text("not a book")'
is "both club copies can write" "$(as_root 'stat -c %u /t/club/progress/*.json | sort | tr "\n" " "')" "1234 2234 "
curl --fail --silent "http://127.0.0.1:$PORT/api/library" >/dev/null
is "a copy clears its inbox whoever filled it" "$(as_root 'ls /t/club/inbox/alex | wc -l')" "0"
is "no folder is reported" "$(curl --silent "http://127.0.0.1:$PORT/api/features" | grep -c '"cant_write":\[\]')" "1"

is "without PUID nothing changes" "$(docker run --rm "$IMAGE" id -u)" "0"
is "a started-as user is kept" "$(docker run --rm --user 77 -e PUID=1234 "$IMAGE" id -u)" "77"
as_root "chown 4321:4321 /t/data/books"
said="$(docker run --rm -e PUID=1234 -e EBOOK_LIB_FOLDER=/data/books -v "$TMP/data/books:/data/books" "$IMAGE" true 2>&1)"
is "a folder it can't write to is named" "$(printf '%s' "$said" | grep -c "can't write to /data/books")" "1"
