#!/usr/bin/env bash
# Makes a new Terminfo folder that is small from the first moment: the stored runs (about 12 GB) stay in Git.
# Usage: scripts/small-copy.sh <new folder> <new branch> <full commit> [folder or .bundle that holds the commit]
# TERMINFO_STORE: optional path to the repository whose Git objects the copy shares (defaults to the repo holding this script).
# TERMINFO_MIN_FREE_GB: optional minimum free space required in GB of 10^9 bytes (defaults to 1).
set -euo pipefail
stop() { echo "small-copy: $1. Nothing was changed." >&2; exit 2; }
[ $# -ge 3 ] || stop "usage: scripts/small-copy.sh <new folder> <new branch> <full commit> [folder or .bundle that holds the commit]"
folder="$1"; branch="$2"; commit="$3"; from="${4:-}"
script_dir="$(cd "$(dirname "$0")" && pwd)"
local_repo="$(git -C "$script_dir" rev-parse --show-toplevel 2>/dev/null || true)"
store="${TERMINFO_STORE:-$local_repo}"
[ -n "$store" ] && [ -d "$store" ] || stop "could not find the source repository (set TERMINFO_STORE)"

# If the store is itself a shared copy, follow .git/objects/info/alternates to the first repository
# so deleting an intermediate copy never breaks the new folder.
git_dir="$(cd "$store" && cd "$(git rev-parse --git-common-dir)" && pwd)"
base_store="$store"
hops=0
while [ -f "$git_dir/objects/info/alternates" ]; do
  hops=$((hops + 1))
  [ "$hops" -le 10 ] || stop "alternates chain exceeds 10 hops from $store"
  alt="$(grep -v '^[[:space:]]*#' "$git_dir/objects/info/alternates" | grep -v '^[[:space:]]*$' | head -n 1 || true)"
  [ -n "$alt" ] || break
  case "$alt" in
    /*) alt_dir="$alt" ;;
    *) alt_dir="$(cd "$git_dir/objects" && cd "$alt" && pwd)" ;;
  esac
  [ -d "$alt_dir" ] || stop "alternate object store $alt_dir is missing"
  parent_git_dir="$(dirname "$alt_dir")"
  [ -d "$parent_git_dir/objects" ] || stop "parent git directory $parent_git_dir has no objects folder"
  git_dir="$parent_git_dir"
  base_store="$parent_git_dir"
done

case "$folder" in /*) ;; *) stop "the new folder needs its whole path" ;; esac
[ ! -e "$folder" ] || stop "$folder is there already"
[ -d "$(dirname "$folder")" ] || stop "$(dirname "$folder") is not there"
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || stop "the commit needs all 40 characters"
[ -z "$from" ] || [ -e "$from" ] || stop "$from is not there"
min_free_gb="${TERMINFO_MIN_FREE_GB:-1}"
[[ "$min_free_gb" =~ ^[0-9]+$ ]] || stop "TERMINFO_MIN_FREE_GB must be a whole number of GB"
free_kb="$(df -Pk "$(dirname "$folder")" | awk 'NR==2 {print $4}')"
free_gb=$((free_kb * 1024 / 1000000000))
[ "$free_gb" -ge "$min_free_gb" ] || stop "only ${free_gb} GB are free, and a new folder needs ${min_free_gb}"

git clone --quiet --no-checkout --shared "$base_store" "$folder"
# If the commit exists only in the local copy where this script ran (or TERMINFO_STORE), fetch it into the new folder.
for src in "$store" "$local_repo"; do
  [ -n "$src" ] && [ -d "$src" ] || continue
  if ! git -C "$folder" cat-file -e "$commit^{commit}" 2>/dev/null && git -C "$src" cat-file -e "$commit^{commit}" 2>/dev/null; then
    git -C "$folder" fetch --quiet --no-tags "$src" "$commit"
  fi
done
if [ -n "$from" ] && ! git -C "$folder" cat-file -e "$commit^{commit}" 2>/dev/null; then
  case "$from" in
    *.bundle) git -C "$folder" fetch --quiet --no-tags "$from" HEAD ;;
    *) git -C "$folder" fetch --quiet --no-tags "$from" "$commit" ;;
  esac
fi
if ! git -C "$folder" cat-file -e "$commit^{commit}" 2>/dev/null; then
  echo "small-copy: $commit is not in $base_store${store:+, $store}${from:+ or $from}. $folder is empty; name the folder or bundle that holds the commit." >&2
  exit 3
fi
# Before the first file is written, so the large folders never reach the disk.
git -C "$folder" sparse-checkout set --no-cone '/*' '!/content/*/' '/content/suites/'
git -C "$folder" switch --quiet --no-track -c "$branch" "$commit"

size="$(du -sm "$folder" | awk '{print $1}')"
if [ -e "$folder/content/probes-apps" ] || [ "$size" -gt 600 ]; then
  echo "small-copy: $folder is ${size} MB and holds stored runs. Stop and remove it before working." >&2
  exit 4
fi
echo "small-copy: $folder is ready on $branch at ${commit:0:10}, ${size} MB."
