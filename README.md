# boof.life

The project page at https://boof.life, served by GitHub Pages. App downloads are release files on this repository.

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
