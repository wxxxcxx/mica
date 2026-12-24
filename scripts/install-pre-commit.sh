#!/bin/sh
# Install the repository pre-commit hook into the shared git hooks directory.
set -eu
repo_root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
common_dir=$(git -C "$repo_root" rev-parse --git-common-dir)
case "$common_dir" in
    /*) ;;
    *) common_dir="$repo_root/$common_dir" ;;
esac
hooks_dir="$common_dir/hooks"
mkdir -p "$hooks_dir"
cp "$repo_root/.githooks/pre-commit" "$hooks_dir/pre-commit"
chmod 755 "$hooks_dir/pre-commit"
echo "installed pre-commit hook at $hooks_dir/pre-commit"
