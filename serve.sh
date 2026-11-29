#!/usr/bin/env bash
set -euo pipefail

repo_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
(cd -- "$repo_dir" && bun run build)
exec "$repo_dir/dist/code-inbox" serve "$@"
