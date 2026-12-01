#!/usr/bin/env bash
set -euo pipefail

# Syncs `main` to the latest upstream nightly release tag (pingdotgg/t3code)
# and rebases `custom/nightly` onto it.
# Usage: ./scripts/fork-sync.sh [optional-tag]

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_DIR"

if [[ -n "$(git status --porcelain)" ]]; then
  echo "Error: working tree is dirty. Commit or stash changes first." >&2
  exit 1
fi

TARGET_TAG="${1:-}"
if [[ -z "$TARGET_TAG" ]]; then
  echo "Querying latest nightly release tag from pingdotgg/t3code..."
  TARGET_TAG="$(curl -fsSL "https://api.github.com/repos/pingdotgg/t3code/releases?per_page=20" | python3 -c '
import json, sys
for r in json.load(sys.stdin):
    tag = r.get("tag_name") or ""
    if "-nightly." in tag:
        print(tag)
        sys.exit(0)
sys.exit(1)
')"
fi

echo "Target nightly tag: $TARGET_TAG"
CURRENT_MAIN="$(git rev-parse --short main)"

git fetch --depth=200 upstream "tag" "$TARGET_TAG"

TARGET_SHA="$(git rev-parse --short "${TARGET_TAG}^{commit}")"
echo "Current main: $CURRENT_MAIN -> Target ($TARGET_TAG): $TARGET_SHA"

if [[ "$CURRENT_MAIN" == "$TARGET_SHA" ]]; then
  echo "Already synced to $TARGET_TAG ($TARGET_SHA)."
  exit 0
fi

git branch -f main "${TARGET_TAG}^{commit}"
git checkout custom/nightly

echo "Rebasing custom/nightly onto $TARGET_TAG ($TARGET_SHA)..."
if git rebase "$TARGET_TAG"; then
  echo "Rebase succeeded cleanly onto $TARGET_TAG."
  echo "Next steps:"
  echo "  1. pnpm install --frozen-lockfile"
  echo "  2. vp run @t3tools/contracts#typecheck && vp run @t3tools/web#typecheck && vp run knip:check"
  echo "  3. git push origin main && git push --force-with-lease origin custom/nightly"
  echo "  4. ./scripts/fork-install-local.sh"
else
  echo ""
  echo "Rebase paused with conflicts. Resolve them using CUSTOM_FORK.md as reference, then run:"
  echo "  git add <resolved-files> && git rebase --continue"
  exit 2
fi
