# XTEINK library transfer

`scripts/xteink_library_sync.py` mirrors an EPUB library into `/HonLib` on the
SD card of an XTEINK running CrossPoint. It copies new and changed books and
removes books it copied earlier that have since left the library. It never
deletes books outside `/HonLib`. It uses CrossPoint's HTTP file transfer API;
HonLib's web app is not involved.

Run it on the machine that holds the books, while the device is in **File
Transfer → Join Network**:

```sh
python3 scripts/xteink_library_sync.py \
  --library /path/to/books \
  --device http://crosspoint.local \
  --serial YOUR_DEVICE_SERIAL \
  --state /path/to/state.json \
  --dry-run
```

Leave out `--dry-run` once the list looks right. The script checks the device's
serial before writing, so it can't fill someone else's reader.

## Run it every minute

`deploy/` holds an example systemd service and timer. Replace the paths and the
serial, copy both to `~/.config/systemd/user/`, then:

```sh
systemctl --user daemon-reload
systemctl --user enable --now xteink-library-sync.timer
journalctl --user -u xteink-library-sync.service -n 50 --no-pager
```

The service quietly exits when the device is not in File Transfer mode, and
tries again on the next run. A failed transfer also retries later, and the
state file records each completed book. If nothing is copied, check that
`crosspoint.local` resolves on the machine that runs it.

## Removing books

Cleanup applies only to files the script recorded inside `/HonLib`, and only if
the device copy still matches the recorded hash. An empty source library or
more than 25 missing books stops cleanup for review; `--allow-large-delete`
overrides the count guard for an intentional bulk removal. Deleting a book from
the library removes it from the device on the next run.
