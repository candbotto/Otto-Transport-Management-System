#!/usr/bin/env bash
# Minifies the scripts and stylesheets of a COPY of the frontend in place (30 Dec 2026, audit: frontend size).
# Usage: scripts/minify-frontend.sh <site folder>   – never run it on frontend/ itself.
# Each file stays a separate ES module with the same name (no bundling), so loading screens one by one is unchanged.
# About 735 KB of scripts become about 515 KB. CI runs the screen tests on this minified copy before it is published.
set -euo pipefail
DIR="${1:?site folder}"
case "$(cd "$DIR" && pwd)" in */frontend) echo "Refusing to minify the source folder"; exit 1;; esac
ESBUILD="${ESBUILD:-npx --yes esbuild@0.28.2}"
cd "$DIR"
$ESBUILD $(find js -name '*.js') --minify --format=esm --legal-comments=none --outdir=js --outbase=js --allow-overwrite --log-level=warning
$ESBUILD $(find assets/css -name '*.css') --minify --outdir=assets/css --outbase=assets/css --allow-overwrite --log-level=warning
for f in $(find js -name '*.js'); do node --input-type=module --check < "$f"; done
echo "Minified: $(find js -name '*.js' | wc -l) scripts, $(cat $(find js -name '*.js') | wc -c) bytes"
