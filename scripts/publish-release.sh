#!/usr/bin/env bash
set -euo pipefail
VERSION="${1:-}"
if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Usage: npm run release:publish -- 0.3.1"
  exit 2
fi
if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "This folder is not a Git repository. Initialize it and add the public OperaSYNC origin first."
  exit 2
fi
if [[ -n "$(git status --porcelain)" ]]; then
  echo "Commit or stash your working changes before publishing a version. No files have been changed."
  exit 2
fi
if ! git remote get-url origin >/dev/null 2>&1; then
  echo "No origin remote is configured. Add your GitHub OperaSYNC repository as origin first."
  exit 2
fi
node scripts/bump-version.mjs "$VERSION"
git add package.json src/main.js src-tauri/Cargo.toml src-tauri/tauri.conf.json
git commit -m "Release OperaSYNC v${VERSION}"
git tag -a "v${VERSION}" -m "OperaSYNC v${VERSION}"
git push origin HEAD
git push origin "v${VERSION}"
echo "Release workflow triggered for v${VERSION}. Review the draft GitHub Release and publish it when the artifacts and latest.json are present."
