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
