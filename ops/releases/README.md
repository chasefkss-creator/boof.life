# Release dashboard backend

This extends the existing paired BoofBox admin API. Neither the website nor
the new Unix socket accepts an anonymous release action.

Install `release_panel.py` beside the live `boof_panel.py` in
`/opt/boofbox-friends/jarvis`. Apply `boof_panel.patch` to that service's
`boof_panel.py` and `serve.patch` to `/opt/frankly-download/serve.py`.
Install `frankly-admin.conf` as
`/etc/systemd/system/frankly-download.service.d/releases.conf`. Back up both
original Python files first. The files should be root-owned and mode 0644.

Reload systemd and restart `frankly-download.service`. Check
`GET /release` over `/run/frankly-release-panel/admin.sock` as the `boofbox`
user. The socket directory is owned by `frankly-download:boofbox` at mode 2750.
The original issuer socket keeps its original permissions. Restarting the
installer service clears its in-memory download code.

Restart `boofbox-friends.service` and verify anonymous `release-issue`
requests return 401. Then test the Releases tab after pairing and signing in.
Only successful checks you record yourself count as device tests. Endpoint
checks are reported separately.

To roll back, restore the original Python files, remove the drop-in and
`release_panel.py`, reload systemd, and restart both services.

## Admin overview

Install `operations.py` in the same VPS directory as `release_panel.py`.
Create `/etc/boof-operations-links.json` with the tailnet addresses for
`jarvis` and `household`. Set ownership to `root:boofbox` and mode 0640.
Keep that file outside Git. The Overview works with the shortcuts omitted
when no file is present.

After restarting `boofbox-friends.service`, verify a signed-out overview
request returns 401 and that the paired view can read the VPS, show services,
and probe public endpoints. Service states describe systemd units. The backup
timestamp is the timer’s last trigger. Probes run from the VPS.

## Transfers and access controls

Deploy drop_store.py alongside operations.py and release_panel.py. Apply
drop.patch to boof_friends.py, then restart boofbox-friends.service.
The /boof-access/drop route uses the existing Funnel and checks the site origin.
Uploads require an authenticated admin session. The public receiver submits
its single-use link secret in a POST body. Release panel actions remain behind
browser pairing and password authentication.
