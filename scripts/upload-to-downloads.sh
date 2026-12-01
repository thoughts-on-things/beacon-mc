#!/usr/bin/env bash
# Upload release files to the Thoughts on Things downloads site
# (https://downloads.thoughtsonthingsllc.com, repo thoughts-on-things/downloads):
# each FILE lands at <bucket>/<PREFIX>/<basename> and is public at
# https://downloads.thoughtsonthingsllc.com/<PREFIX>/<basename>.
#
#   scripts/upload-to-downloads.sh beacon/launcher/0.82.1 a.dmg a.dmg.sig ...
#
# Auth is a Cloudflare API token with R2 object write on the bucket
# (CLOUDFLARE_API_TOKEN) plus CLOUDFLARE_ACCOUNT_ID. DOWNLOADS_R2_BUCKET
# overrides the bucket (default `downloads`).
set -euo pipefail

prefix="${1:?usage: upload-to-downloads.sh PREFIX FILE...}"
shift
[ "$#" -gt 0 ] || { echo "no files to upload to the downloads site" >&2; exit 1; }
: "${CLOUDFLARE_API_TOKEN:?CLOUDFLARE_API_TOKEN is not set}"
: "${CLOUDFLARE_ACCOUNT_ID:?CLOUDFLARE_ACCOUNT_ID is not set}"
bucket="${DOWNLOADS_R2_BUCKET:-downloads}"

for f in "$@"; do
  key="${prefix%/}/$(basename -- "$f")"
  echo "uploading $f -> r2://${bucket}/${key}"
  npx --yes wrangler@4.165.0 r2 object put "${bucket}/${key}" --file "$f" --remote
done
