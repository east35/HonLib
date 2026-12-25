#!/bin/sh
# Start HonLib as the user that should own its files (PUID and PGID).
#
# Without them the container runs as whoever started it, as it always has. With
# them, what an earlier version created as root is handed over first. Files that
# belong to anyone else are left alone.
set -eu

if [ "$(id -u)" != 0 ] || [ -z "${PUID:-}" ] || [ "$PUID" = 0 ]; then
  exec "$@"
fi
PGID="${PGID:-$PUID}"
case "$PUID$PGID" in
  *[!0-9]*) echo "PUID and PGID must be numbers: see 'id -u' and 'id -g'." >&2; exit 1 ;;
esac

# The book club folder is shared with copies that may run as another user.
if [ -d "${EBOOK_LIB_CLUB_DIR:-}" ]; then
  find "$EBOOK_LIB_CLUB_DIR" -xdev -type d -uid 0 -exec chmod 0777 {} + 2>/dev/null || true
fi

for dir in "${EBOOK_LIB_CONFIG_DIR:-}" "${EBOOK_LIB_JOURNAL_DIR:-}" "${EBOOK_LIB_STAGING:-}" \
           "${EBOOK_LIB_FOLDER:-}" "${EBOOK_LIB_CLUB_DIR:-}" \
           "${EBOOK_LIB_SHARED_DIR:+$EBOOK_LIB_SHARED_DIR/${EBOOK_LIB_MEMBER:-}}"; do
  [ -n "$dir" ] && [ -d "$dir" ] || continue
  # -xdev and -h: never follow a link or another mount out of the folder.
  find "$dir" -xdev -uid 0 -exec chown -h "$PUID:$PGID" {} + 2>/dev/null || true
  if ! setpriv --reuid="$PUID" --regid="$PGID" --clear-groups test -w "$dir"; then
    echo "HonLib runs as user $PUID, group $PGID, who can't write to $dir." >&2
    echo "Set PUID and PGID in .env to the owner of that folder on the host." >&2
  fi
done

export HOME=/tmp
exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups "$@"
