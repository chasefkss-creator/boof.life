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

## Notification Center and VPS controls

Back up the deployed Python modules first. Install alerts.py and control.py
beside release_panel.py, update release_panel.py and apply alerts.patch to
the already patched boof_panel.py. Install control_helper.py as root-owned
0644 at /usr/local/lib/boof-control/control_helper.py. Only the boofbox group
and root should have access to its socket. The helper receives a fixed set of
requests. It writes /var/lib/boof-control/audit.jsonl before making changes.
Include this file in local log rotation. Never give the web process sudo.

Provide /etc/boof-alerts.topic as a root-owned 0600 file holding only the
owner's Jarvis ntfy topic. Use an empty file for inbox-only installations.
Keep the topic outside Git. Disable phone delivery before rotating that file.
Install boof-control.service and boof-alerts.{service,timer} under
/etc/systemd/system, reload systemd and enable and start boof-control.service
and boof-alerts.timer. Restart boofbox-friends.service when transfers are idle.
Check the alerts service result and sign in to verify graphs and backup history.
Use disposable records or mocks to test actions. Restart requests have a
30-second cooldown per service and backup requests a five-minute cooldown.

Service and endpoint probes run once per minute. Two consecutive failures
trigger an alert. Release baselines refresh every ten minutes. No build
notification is sent on the first successful sample. To roll back, disable
and stop the timer and helper, stop the alert worker, restore both previous
panel modules and restart boofbox-friends.service.

## Public feedback

Install feedback.py alongside release_panel.py and apply feedback.patch to
the VPS copy of boof_friends.py after drop.patch. Restart boofbox-friends.service.
The public endpoint accepts new reports from boof.life. Listing and updating
reports still require admin sign-in. Existing SQLite entries keep their
contents and appear as manual entries after migration.

## Roadmap votes

Deploy the VPS changes before publishing the website. Back up the deployed
`release_panel.py` and `boof_friends.py`. Install `roadmap_votes.py` beside
them first, then update `release_panel.py` and apply `roadmap_votes.patch`
to the deployed `boof_friends.py` after the feedback patch. Restart
`boofbox-friends.service` when transfers are idle. Before publishing, verify
that the public vote preflight and read succeed from the site origin, another
origin gets 403, and the signed-out `roadmap-votes` admin action returns 401.
To roll back, restore both backed-up modules and restart the service.

Vote totals are available in Admin → Feedback → Roadmap votes. Votes use a
random browser identifier retained in local storage. The VPS keeps the
identifier and selected idea only. Addresses are held in memory for the
hourly write limit.
