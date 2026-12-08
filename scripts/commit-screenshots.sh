#!/usr/bin/env bash
# Commit the catalog screenshots in screenshots/ and nothing else.
# Usage: scripts/commit-screenshots.sh [commit message]
# Only screenshots/ is staged. Other changes stay unstaged. Nothing is pushed.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

MESSAGE="${1:-Update screenshots}"

if [ -z "$(git status --porcelain -- screenshots/)" ]; then
  echo "No screenshot changes in screenshots/. Nothing to commit."
  exit 0
fi

git add -A -- screenshots/

if git diff --cached --quiet -- screenshots/; then
  echo "Nothing staged in screenshots/ after add. Nothing to commit."
  exit 0
fi

echo "Staged screenshot changes:"
git diff --cached --stat -- screenshots/

git commit -m "$MESSAGE

Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>" -- screenshots/

echo "Committed. Not pushed. Run 'git push' when ready."
