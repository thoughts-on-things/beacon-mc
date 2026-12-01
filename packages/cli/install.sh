#!/usr/bin/env sh
set -eu

# Beacon CLI installer.
#
# Beacon's container images are public on GHCR, so this installs the CLI with
# NO GitHub token: it pulls the public `cli` image and extracts the prebuilt app
# (node_modules + dist) onto the host. The image bundles its deps, so the host
# only needs Docker + a Node 20+ runtime to launch `beacon` — no `npm install`.
#
# Hosted at https://beacon-mc.io/install.sh (which injects the current version):
#   curl -fsSL https://beacon-mc.io/install.sh | sh
#
# Pin a version explicitly:
#   BEACON_CLI_VERSION=0.31.1 sh install.sh
#
# Set BEACON_NO_ANIMATION=1 (or NO_COLOR) for plain, unanimated output.

repo="${BEACON_REPO:-thoughts-on-things/beacon}"
# BEACON_IMAGE_REGISTRY selects the registry host. Default: registry.beacon-mc.io
# (Beacon's own registry; anonymous pull). Set BEACON_IMAGE_REGISTRY=ghcr.io to
# fall back to GHCR, which the release pipeline still mirrors from.
# BEACON_CLI_IMAGE_REPO still overrides the entire repo path (e.g. private forks).
registry="${BEACON_IMAGE_REGISTRY:-registry.beacon-mc.io}"
image_repo="${BEACON_CLI_IMAGE_REPO:-${registry}/${repo}/cli}"
install_dir="${BEACON_INSTALL_DIR:-$HOME/.local/share/beacon-cli}"
bin_dir="${BEACON_BIN_DIR:-$HOME/.local/bin}"

# The hosted installer rewrites this placeholder with the current release. A raw
# copy (the one bundled in the image for self-update) leaves it untouched, and
# self-update always passes BEACON_CLI_VERSION, so the placeholder is unused.
default_version="@BEACON_CLI_DEFAULT_VERSION@"
case "$default_version" in *BEACON_CLI_DEFAULT_VERSION* | "latest" | "") default_version="" ;; esac

# ---------------------------------------------------------------------------
# Presentation. All cosmetic; gated on an interactive, color-capable terminal
# and degrades to plain text otherwise. The logo is the Beacon brand "ziggurat"
# mark rendered with truecolor half-blocks (matches packages/ui BeaconMark).
# ---------------------------------------------------------------------------
GREEN='\033[38;2;74;222;128m'
DIM='\033[38;2;107;114;128m'
BOLD='\033[1m'
RESET='\033[0m'

is_fancy() {
  [ -t 1 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-dumb}" != "dumb" ] && [ "${BEACON_NO_ANIMATION:-0}" != "1" ]
}

nap() { sleep "$1" 2>/dev/null || true; }

logo_normal() {
  _d="${1:-}"
  printf '   \033[0m \033[0m \033[0m \033[0m \033[0m \033[0m \033[0m \033[38;2;187;247;208m\033[48;2;187;247;208m\342\226\200\033[38;2;187;247;208m\033[48;2;187;247;208m\342\226\200\033[0m \033[0m \033[0m \033[0m \033[0m \033[0m \033[0m \033[0m\n'; [ -n "$_d" ] && nap "$_d" || true
  printf '   \033[0m \033[0m \033[0m \033[0m \033[0m \033[0m\033[38;2;52;211;153m\342\226\204\033[38;2;187;247;208m\033[48;2;52;211;153m\342\226\200\033[38;2;187;247;208m\033[48;2;52;211;153m\342\226\200\033[38;2;187;247;208m\033[48;2;52;211;153m\342\226\200\033[38;2;187;247;208m\033[48;2;52;211;153m\342\226\200\033[0m\033[38;2;52;211;153m\342\226\204\033[0m \033[0m \033[0m \033[0m \033[0m \033[0m\n'; [ -n "$_d" ] && nap "$_d" || true
  printf '   \033[0m \033[0m \033[0m \033[0m \033[0m\033[38;2;52;211;153m\342\226\204\033[38;2;74;222;128m\033[48;2;74;222;128m\342\226\200\033[38;2;74;222;128m\033[48;2;74;222;128m\342\226\200\033[38;2;74;222;128m\033[48;2;74;222;128m\342\226\200\033[38;2;74;222;128m\033[48;2;74;222;128m\342\226\200\033[38;2;74;222;128m\033[48;2;74;222;128m\342\226\200\033[38;2;74;222;128m\033[48;2;74;222;128m\342\226\200\033[0m\033[38;2;52;211;153m\342\226\204\033[0m \033[0m \033[0m \033[0m \033[0m\n'; [ -n "$_d" ] && nap "$_d" || true
  printf '   \033[0m \033[0m \033[0m \033[0m\033[38;2;52;211;153m\342\226\204\033[38;2;74;222;128m\033[48;2;74;222;128m\342\226\200\033[38;2;74;222;128m\033[48;2;74;222;128m\342\226\200\033[38;2;74;222;128m\033[48;2;74;222;128m\342\226\200\033[38;2;74;222;128m\033[48;2;74;222;128m\342\226\200\033[38;2;74;222;128m\033[48;2;74;222;128m\342\226\200\033[38;2;74;222;128m\033[48;2;74;222;128m\342\226\200\033[38;2;74;222;128m\033[48;2;74;222;128m\342\226\200\033[38;2;74;222;128m\033[48;2;74;222;128m\342\226\200\033[0m\033[38;2;52;211;153m\342\226\204\033[0m \033[0m \033[0m \033[0m\n'; [ -n "$_d" ] && nap "$_d" || true
  printf '   \033[0m \033[0m \033[0m\033[38;2;52;211;153m\342\226\204\033[38;2;22;163;74m\033[48;2;22;163;74m\342\226\200\033[38;2;22;163;74m\033[48;2;22;163;74m\342\226\200\033[38;2;22;163;74m\033[48;2;22;163;74m\342\226\200\033[38;2;22;163;74m\033[48;2;22;163;74m\342\226\200\033[38;2;22;163;74m\033[48;2;22;163;74m\342\226\200\033[38;2;22;163;74m\033[48;2;22;163;74m\342\226\200\033[38;2;22;163;74m\033[48;2;22;163;74m\342\226\200\033[38;2;22;163;74m\033[48;2;22;163;74m\342\226\200\033[38;2;22;163;74m\033[48;2;22;163;74m\342\226\200\033[38;2;22;163;74m\033[48;2;22;163;74m\342\226\200\033[0m\033[38;2;52;211;153m\342\226\204\033[0m \033[0m \033[0m\n'; [ -n "$_d" ] && nap "$_d" || true
  printf '   \033[0m \033[0m\033[38;2;52;211;153m\342\226\204\033[38;2;22;163;74m\033[48;2;22;163;74m\342\226\200\033[38;2;22;163;74m\033[48;2;22;163;74m\342\226\200\033[38;2;22;163;74m\033[48;2;22;163;74m\342\226\200\033[38;2;22;163;74m\033[48;2;22;163;74m\342\226\200\033[38;2;22;163;74m\033[48;2;22;163;74m\342\226\200\033[38;2;22;163;74m\033[48;2;22;163;74m\342\226\200\033[38;2;22;163;74m\033[48;2;22;163;74m\342\226\200\033[38;2;22;163;74m\033[48;2;22;163;74m\342\226\200\033[38;2;22;163;74m\033[48;2;22;163;74m\342\226\200\033[38;2;22;163;74m\033[48;2;22;163;74m\342\226\200\033[38;2;22;163;74m\033[48;2;22;163;74m\342\226\200\033[38;2;22;163;74m\033[48;2;22;163;74m\342\226\200\033[0m\033[38;2;52;211;153m\342\226\204\033[0m \033[0m\n'; [ -n "$_d" ] && nap "$_d" || true
  printf '   \033[0m \033[0m\033[38;2;5;46;22m\342\226\200\033[0m\033[38;2;5;46;22m\342\226\200\033[0m\033[38;2;5;46;22m\342\226\200\033[0m\033[38;2;5;46;22m\342\226\200\033[0m\033[38;2;5;46;22m\342\226\200\033[0m\033[38;2;5;46;22m\342\226\200\033[0m\033[38;2;5;46;22m\342\226\200\033[0m\033[38;2;5;46;22m\342\226\200\033[0m\033[38;2;5;46;22m\342\226\200\033[0m\033[38;2;5;46;22m\342\226\200\033[0m\033[38;2;5;46;22m\342\226\200\033[0m\033[38;2;5;46;22m\342\226\200\033[0m\033[38;2;5;46;22m\342\226\200\033[0m\033[38;2;5;46;22m\342\226\200\033[0m \033[0m\n'; [ -n "$_d" ] && nap "$_d" || true
}

logo_glow() {
  printf '   \033[0m \033[0m \033[0m \033[0m \033[0m \033[0m \033[0m \033[38;2;218;251;229m\033[48;2;218;251;229m\342\226\200\033[38;2;218;251;229m\033[48;2;218;251;229m\342\226\200\033[0m \033[0m \033[0m \033[0m \033[0m \033[0m \033[0m \033[0m\n'
  printf '   \033[0m \033[0m \033[0m \033[0m \033[0m \033[0m\033[38;2;143;231;199m\342\226\204\033[38;2;218;251;229m\033[48;2;143;231;199m\342\226\200\033[38;2;218;251;229m\033[48;2;143;231;199m\342\226\200\033[38;2;218;251;229m\033[48;2;143;231;199m\342\226\200\033[38;2;218;251;229m\033[48;2;143;231;199m\342\226\200\033[0m\033[38;2;143;231;199m\342\226\204\033[0m \033[0m \033[0m \033[0m \033[0m \033[0m\n'
  printf '   \033[0m \033[0m \033[0m \033[0m \033[0m\033[38;2;143;231;199m\342\226\204\033[38;2;155;237;185m\033[48;2;155;237;185m\342\226\200\033[38;2;155;237;185m\033[48;2;155;237;185m\342\226\200\033[38;2;155;237;185m\033[48;2;155;237;185m\342\226\200\033[38;2;155;237;185m\033[48;2;155;237;185m\342\226\200\033[38;2;155;237;185m\033[48;2;155;237;185m\342\226\200\033[38;2;155;237;185m\033[48;2;155;237;185m\342\226\200\033[0m\033[38;2;143;231;199m\342\226\204\033[0m \033[0m \033[0m \033[0m \033[0m\n'
  printf '   \033[0m \033[0m \033[0m \033[0m\033[38;2;143;231;199m\342\226\204\033[38;2;155;237;185m\033[48;2;155;237;185m\342\226\200\033[38;2;155;237;185m\033[48;2;155;237;185m\342\226\200\033[38;2;155;237;185m\033[48;2;155;237;185m\342\226\200\033[38;2;155;237;185m\033[48;2;155;237;185m\342\226\200\033[38;2;155;237;185m\033[48;2;155;237;185m\342\226\200\033[38;2;155;237;185m\033[48;2;155;237;185m\342\226\200\033[38;2;155;237;185m\033[48;2;155;237;185m\342\226\200\033[38;2;155;237;185m\033[48;2;155;237;185m\342\226\200\033[0m\033[38;2;143;231;199m\342\226\204\033[0m \033[0m \033[0m \033[0m\n'
  printf '   \033[0m \033[0m \033[0m\033[38;2;143;231;199m\342\226\204\033[38;2;127;204;155m\033[48;2;127;204;155m\342\226\200\033[38;2;127;204;155m\033[48;2;127;204;155m\342\226\200\033[38;2;127;204;155m\033[48;2;127;204;155m\342\226\200\033[38;2;127;204;155m\033[48;2;127;204;155m\342\226\200\033[38;2;127;204;155m\033[48;2;127;204;155m\342\226\200\033[38;2;127;204;155m\033[48;2;127;204;155m\342\226\200\033[38;2;127;204;155m\033[48;2;127;204;155m\342\226\200\033[38;2;127;204;155m\033[48;2;127;204;155m\342\226\200\033[38;2;127;204;155m\033[48;2;127;204;155m\342\226\200\033[38;2;127;204;155m\033[48;2;127;204;155m\342\226\200\033[0m\033[38;2;143;231;199m\342\226\204\033[0m \033[0m \033[0m\n'
  printf '   \033[0m \033[0m\033[38;2;143;231;199m\342\226\204\033[38;2;127;204;155m\033[48;2;127;204;155m\342\226\200\033[38;2;127;204;155m\033[48;2;127;204;155m\342\226\200\033[38;2;127;204;155m\033[48;2;127;204;155m\342\226\200\033[38;2;127;204;155m\033[48;2;127;204;155m\342\226\200\033[38;2;127;204;155m\033[48;2;127;204;155m\342\226\200\033[38;2;127;204;155m\033[48;2;127;204;155m\342\226\200\033[38;2;127;204;155m\033[48;2;127;204;155m\342\226\200\033[38;2;127;204;155m\033[48;2;127;204;155m\342\226\200\033[38;2;127;204;155m\033[48;2;127;204;155m\342\226\200\033[38;2;127;204;155m\033[48;2;127;204;155m\342\226\200\033[38;2;127;204;155m\033[48;2;127;204;155m\342\226\200\033[38;2;127;204;155m\033[48;2;127;204;155m\342\226\200\033[0m\033[38;2;143;231;199m\342\226\204\033[0m \033[0m\n'
  printf '   \033[0m \033[0m\033[38;2;118;140;127m\342\226\200\033[0m\033[38;2;118;140;127m\342\226\200\033[0m\033[38;2;118;140;127m\342\226\200\033[0m\033[38;2;118;140;127m\342\226\200\033[0m\033[38;2;118;140;127m\342\226\200\033[0m\033[38;2;118;140;127m\342\226\200\033[0m\033[38;2;118;140;127m\342\226\200\033[0m\033[38;2;118;140;127m\342\226\200\033[0m\033[38;2;118;140;127m\342\226\200\033[0m\033[38;2;118;140;127m\342\226\200\033[0m\033[38;2;118;140;127m\342\226\200\033[0m\033[38;2;118;140;127m\342\226\200\033[0m\033[38;2;118;140;127m\342\226\200\033[0m\033[38;2;118;140;127m\342\226\200\033[0m \033[0m\n'
}

intro() {
  if ! is_fancy; then
    printf '\n  Beacon CLI installer\n\n'
    return 0
  fi
  printf '\033[?25l'                    # hide cursor
  printf '\n'
  logo_normal 0.05                      # reveal top-down (beam first)
  _n=0                                  # pulse: the beacon "powers on"
  while [ "$_n" -lt 2 ]; do
    printf '\033[7A'; logo_glow;   nap 0.09
    printf '\033[7A'; logo_normal; nap 0.11
    _n=$((_n + 1))
  done
  printf '\n   %b%bB E A C O N%b\n' "$BOLD" "$GREEN" "$RESET"
  printf '   %bMinecraft servers, self-hosted.%b\n\n' "$DIM" "$RESET"
  printf '\033[?25h'                    # show cursor
}

# step LABEL CMD... — run CMD with a beacon spinner; ✓/✗ when done. Output is
# captured and only shown on failure so the success path stays clean.
step() {
  _label="$1"; shift
  if ! is_fancy; then
    printf '  %s ...\n' "$_label"
    "$@"
    return $?
  fi
  _log="$(mktemp 2>/dev/null || echo /tmp/beacon-install.$$)"
  "$@" >"$_log" 2>&1 &
  _pid=$!
  _frames='\342\234\246 \342\234\266 \342\234\267 \342\234\270 \342\234\271 \342\234\272 \342\234\270 \342\234\266'
  printf '\033[?25l'
  while kill -0 "$_pid" 2>/dev/null; do
    _f="${_frames%% *}"; _frames="${_frames#* } ${_f}"
    printf '\r  %b%b%b %s ' "$GREEN" "$_f" "$RESET" "$_label"
    nap 0.09
  done
  if wait "$_pid"; then _rc=0; else _rc=$?; fi
  printf '\033[?25h\r\033[2K'
  if [ "$_rc" -eq 0 ]; then
    printf '  %b\342\234\223%b %s\n' "$GREEN" "$RESET" "$_label"
  else
    printf '  \033[31m\342\234\227%b %s\n' "$RESET" "$_label"
    [ -s "$_log" ] && sed 's/^/    /' "$_log" >&2 || true
  fi
  rm -f "$_log"
  return "$_rc"
}

# ---------------------------------------------------------------------------

intro

version="${BEACON_CLI_VERSION:-$default_version}"
if [ -z "$version" ]; then
  echo "Set BEACON_CLI_VERSION=<x.y.z>, or install via https://beacon-mc.io/install.sh" >&2
  exit 1
fi
version="${version#v}"

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is required to install Beacon (it runs the server stack)." >&2
  echo "Install Docker Engine, then re-run this installer." >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 20+ is required to run the Beacon CLI." >&2
  echo "Install Node, then re-run this installer." >&2
  exit 1
fi

major="$(node -p "Number(process.versions.node.split('.')[0])" 2>/dev/null || echo 0)"
if [ "$major" -lt 20 ]; then
  echo "Node.js 20+ is required; found $(node -v 2>/dev/null || echo none)." >&2
  exit 1
fi

image="${image_repo}:${version}"

step "Pulling Beacon CLI $version" docker pull "$image"

# Extract the prebuilt app from the image. Copy the whole /app tree so pnpm's
# (relative) node_modules symlinks resolve in place on the host.
remove_install_dir() {
  if [ ! -e "$install_dir" ]; then
    return 0
  fi
  if rm -rf "$install_dir" 2>/dev/null; then
    return 0
  fi
  _parent="$(dirname "$install_dir")"
  _base="$(basename "$install_dir")"
  docker run --rm -v "$_parent:/target" --entrypoint sh "$image" \
    -c 'rm -rf "/target/$1"' sh "$_base"
}

normalize_install_owner() {
  _uid="$(id -u 2>/dev/null || echo "")"
  _gid="$(id -g 2>/dev/null || echo "")"
  [ -n "$_uid" ] && [ -n "$_gid" ] || return 0
  if docker run --rm -v "$install_dir:/target" --entrypoint sh "$image" \
    -c 'chown -R "$1:$2" /target && chmod -R u+rwX /target' sh "$_uid" "$_gid" >/dev/null 2>&1; then
    return 0
  fi
  chmod -R u+rwX "$install_dir" 2>/dev/null || true
  return 0
}

extract() {
  _cid="$(docker create "$image")"
  remove_install_dir
  mkdir -p "$(dirname "$install_dir")" "$bin_dir"
  docker cp "$_cid:/app/." "$install_dir"
  docker rm -f "$_cid" >/dev/null 2>&1 || true
  normalize_install_owner
}
step "Installing to $install_dir" extract

entry="$install_dir/packages/cli/dist/index.js"
if [ ! -f "$entry" ]; then
  echo "Install failed: $entry not found in the CLI image." >&2
  exit 1
fi
chmod +x "$entry"
ln -sfn "$entry" "$bin_dir/beacon"

# Smoke-test the extracted binary so a broken extraction fails loudly here.
if ! "$bin_dir/beacon" --version >/dev/null 2>&1; then
  echo "Install failed: extracted CLI did not run ($bin_dir/beacon --version)." >&2
  exit 1
fi

# Success panel.
if is_fancy; then
  printf '\n  %b%bBeacon CLI %s%b  is ready.\n' "$BOLD" "$GREEN" "$version" "$RESET"
  printf '  %b%s%b\n' "$DIM" "$bin_dir/beacon" "$RESET"
else
  printf '\nBeacon CLI %s installed at %s\n' "$version" "$install_dir"
  printf 'Binary linked at %s/beacon\n' "$bin_dir"
fi

case ":$PATH:" in
  *":$bin_dir:"*) ;;
  *) printf '  %bAdd %s to PATH:%b export PATH="%s:$PATH"\n' "$DIM" "$bin_dir" "$RESET" "$bin_dir" ;;
esac

printf '\n  Next:  %bbeacon%b   %b# guided setup + deploy in ~/.beacon%b\n\n' "$BOLD" "$RESET" "$DIM" "$RESET"
