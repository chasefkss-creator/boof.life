# boof.life

The project page at https://boof.life, served by GitHub Pages. App downloads are release files on this repository.

## Android downloads

- [BoofBox Mobile](https://boof.life/downloads/#boofbox) · [GitHub release, APK, and source](https://github.com/chasefkss-creator/boof.life/releases/tag/boofbox-mobile-0.2.3)
- [BoofBox Friends](https://boof.life/downloads/#boofbox-friends) · Android phones and Android TV by invitation
- [Movie Night](https://boof.life/downloads/#movie-night) · [GitHub release](https://github.com/chasefkss-creator/boof.life/releases/tag/movie-night-0.13.0)
- [Crate Night Press](https://boof.life/downloads/#crate-night-press) · [Android 0.8.0 debug preview](https://github.com/chasefkss-creator/boof.life/releases/tag/crate-night-press-0.8.0-debug)
- [Frank’s Journey](https://boof.life/downloads/#franks-journey) · [GitHub release](https://github.com/chasefkss-creator/boof.life/releases/tag/franks-journey-1.4)
- [Game Harbor Android Companion](https://boof.life/downloads/#game-harbor) · [GitHub release](https://github.com/chasefkss-creator/game-harbor/releases/tag/windows-host-v0.1.0-preview.13)
- [Frankly](https://boof.life/downloads/#frankly) · Android download code required

## Service status

`status.json` holds the public service status. To edit it, run this from the repository root:

```sh
python3 -B tools/status_admin.py
```

Open the printed address and enter the printed token. The server only accepts connections from this computer, and each run makes a new token. It picks a free port automatically; use `--port` to choose one.

Saving changes the local file only. To publish `status.json` and nothing else:

```sh
git log --oneline origin/main..main   # should be empty, since push sends these too
git add status.json
git commit -m "Update service status" -- status.json
git push origin main
```

Run the tests with:

```sh
python3 -B tools/test_status_admin.py
```

## Automated uptime

`tools/check_uptime.py PATH` records a fresh sample and retains 30 UTC days
of daily pass and total counts. The public page reads `uptime.json` from the
`uptime` branch, which is separate from the GitHub Pages source branch.

On the CachyOS PC, the `boof-life-uptime.timer` user timer runs every 15 minutes.
Its service runs the checker and pushes observations from a dedicated checkout
under `~/.local/share/boof-life-uptime/repo`. Check the latest run with
`journalctl --user -u boof-life-uptime.service -n 20`.

Set a service back to Unknown in the editor to hand its live status back to
the monitor. Missing samples do not count for or against the uptime percentage.
The page expires automated current statuses after 45 minutes.

## Game Harbor downloads

The downloads page includes a working set of desktop links in HTML. On each page load,
`downloads/harbor-release.js` checks the 50 most recent public releases of
`chasefkss-creator/game-harbor`. It uses the newest published release with all three
uploaded assets, sorted by publication time. GitHub pre-releases display “In testing”.

- Windows uses `Game-Harbor-Lighthouse-Setup-x64.exe`.
- Linux uses `Game-Harbor-Lighthouse-Preview-N-linux-x64.zip`.
- Checksums use `SHA256SUMS`.

The optional `Preview-N-` segment works for both desktop files. The Android companion
is separate. If JavaScript is disabled or the GitHub API is unavailable, the static
links remain. When retiring that fallback, update its links, label and
`data-published` timestamp together. Run `python3 tools/test_harbor_release.py` with
Firefox installed to test selection, missing files and offline behavior.

## Private release dashboard

Sign in at [boof.life/admin](https://boof.life/admin/) with the existing paired
browser and open **Releases**. Game Harbor uses the same release picker as the
public Downloads page. Select a version and platform to copy the exact installer
link, verify it responds, or record a successful device test. The Android
Companion follows its own APK link from Downloads and keeps a separate test
record from the desktop builds.

Frankly shows the Android version loaded by the VPS installer service. Each new
code replaces any unused code and expires after 10 minutes. Copy the invite only
to the intended recipient. The Android download code is separate from Windows
setup and chat access. The dashboard can copy a draft for What’s New.

The paired API uses the deployment files in `ops/releases/`. Frankly’s existing
issuer also listens on a separate private Unix socket accessible to the BoofBox
service. The website admin authenticates requests before using that socket.
Install the backend before publishing its dashboard frontend.

## Admin overview

After signing in, **Overview** shows VPS uptime, load, memory, disk, service
states, and the last trigger of the household backup timer. **Check** runs a
single fixed endpoint probe from the VPS. The public Status page provides
external uptime history. A timer trigger records when a backup was started.

| Existing panel | Where its controls live |
| --- | --- |
| BoofBox Friends and app release handoff | Friends and Releases tabs |
| Jarvis owner controls, Forge approvals, DBOX builds, App Shelf, and Movie Night | Jarvis shortcut over Tailscale |
| Household backups, VPS and PC health | Household dashboard over Tailscale |
| Game Harbor host, invitations, packs and Minecraft server management | Game Harbor and Jarvis |
| Game Lab, Save Vault and Crash Detective | Desktop tools on the PC |

The Overview backend reads service state and exposes a fixed list of probes.
Private shortcuts come from a server-side configuration file.

Overview → Remote access shows pairing and invite counts. Revoking pairings
signs out other sessions and clears saved pairings and unused pairing codes.
Your current session keeps its original expiry. Get a new Jarvis pairing
code at the next sign-in. Cancel pending BoofBox codes separately to leave
linked devices alone. Neither action cancels existing Boof Drop links.

## Boof Drop

Sign in to Admin and choose Boof Drop to send a file (up to 32 MiB) or pasted
text (up to 64 KiB). Open Admin → Boof Drop on any paired and signed-in
device to download it for ten minutes after upload. Downloads leave the
file in the inbox until it expires or you remove it. To share with someone
outside Admin, send the optional one-time link privately. The person who opens the link can see the filename and
size. Pressing Receive reserves the link until the VPS finishes sending.
A failed server write releases the reservation. If a connection fails after
the VPS finishes sending, create a new link. A successful receive consumes the shared link. The file stays in Admin
until its original expiry or removal. The receive page keeps its own
ten-minute browser copy and uses browser storage to survive refreshes.

The VPS holds up to 12 transfers totaling 96 MiB in memory. Transfers expire
after ten minutes and disappear on service restart. The VPS can read the
contents. Keep transfer links out of public posts.

## Notifications and VPS controls

In Admin → Alerts, review the last 200 notifications and mark them read.
Phone delivery starts off. To receive generic reminders, subscribe to the Jarvis
background topic in ntfy and enable phone alerts here. The VPS uses its own
copy of that topic while your PC is offline. Disable here before changing
the topic or turning off Jarvis alerts. The VPS cannot report its own total
outage, so keep external monitoring enabled.

VPS controls shows the last three minutes of measurements collected while
viewing the tab. It also shows service lifecycle events, backup history and
recent changes. Restart requests can interrupt connected users. An accepted
request means systemd queued the action. Check service state or backup
history for the outcome. Maintenance pauses routine phone notifications
for 15 minutes to four hours. Access alerts and inbox entries continue.
