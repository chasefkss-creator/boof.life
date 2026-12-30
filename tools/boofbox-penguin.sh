#!/usr/bin/env bash
# Change the BoofBox penguin on boof.life/downloads/. Usage: boofbox-penguin.sh 1|2|3|4
#   1 Movie Night  2 Director's Cut  3 Orbital Replay  4 Snow Day
set -euo pipefail
case ${1:-} in
  1) alt='BoofBox penguin wearing 3D glasses and holding a tub of popcorn' ;;
  2) alt='BoofBox penguin wearing a purple beret and holding a clapperboard' ;;
  3) alt='BoofBox penguin in a space helmet flying past a ringed planet' ;;
  4) alt='BoofBox penguin wearing a knit hat and red scarf on a sled' ;;
  *) sed -n '2,3p' "$0"; exit 2 ;;
esac
# Work in a throwaway copy of what is live, so local edits are never touched or published.
repo=$HOME/Documents/Codex/boof-life
git -C "$repo" fetch -q origin main
work=$(mktemp -d -p "${TMPDIR:-/tmp}")
trap 'git -C "$repo" worktree remove --force "$work/site"; rmdir "$work"' EXIT
git -C "$repo" worktree add -q --detach "$work/site" origin/main
page=$work/site/downloads/index.html
sed -i -E "s|(boofbox/penguin-)[1-4](\.svg)|\1$1\2|; /boofbox\/penguin-/{n;s|alt=\"[^\"]*\"|alt=\"$alt\"|}" "$page"
if git -C "$work/site" diff --quiet; then echo "Penguin $1 is already showing."; exit; fi
git -C "$work/site" commit -qam "Show BoofBox penguin $1"
git -C "$work/site" push -q origin HEAD:main
echo "Penguin $1 will be live in a minute or two."
