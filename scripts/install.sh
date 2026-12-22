#!/usr/bin/env bash
# Install or update Golu Studio on macOS or Linux.
#
#   curl -fsSL https://raw.githubusercontent.com/anuragsingh-web/golu-studio/main/scripts/install.sh | bash
#
# Run the same command again to update. .env, generated games and local data are kept.
# Overrides: GOLU_REPO, GOLU_REF (default main), GOLU_HOME (default ~/GoluStudio), GOLU_NO_START=1.
set -euo pipefail

REPO="${GOLU_REPO:-https://github.com/anuragsingh-web/golu-studio.git}"
REF="${GOLU_REF:-main}"
DEST="${GOLU_HOME:-$HOME/GoluStudio}"
export GIT_TERMINAL_PROMPT=0

while [ $# -gt 0 ]; do
  case "$1" in
    --ref) REF="$2"; shift 2 ;;
    --dest) DEST="$2"; shift 2 ;;
    --repo) REPO="$2"; shift 2 ;;
    *) echo "Unknown option: $1"; exit 1 ;;
  esac
done

say() { printf '\n%s\n' "$1"; }
open_url() {
  if command -v open >/dev/null 2>&1; then open "$1" >/dev/null 2>&1 || true
  elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$1" >/dev/null 2>&1 || true
  fi
}

ensure_node() {
  export PATH="$HOME/.local/golu-node/bin:$PATH"
  if command -v node >/dev/null 2>&1; then
    local major
    major="$(node -p "Number(process.versions.node.split('.')[0])")"
    if [ "$major" -ge 18 ]; then
      echo "Node $(node -v) is already installed."
      return
    fi
    echo "Node $(node -v) is older than 18. Installing Node 22 into ~/.local/golu-node (no admin password)."
  else
    echo "Node.js was not found. Installing Node 22 into ~/.local/golu-node (no admin password)."
  fi
  local os arch ver url tmp
  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) echo "This installer supports macOS and Linux. On Windows, run the PowerShell one-liner in the README."; exit 1 ;;
  esac
  case "$(uname -m)" in
    x86_64|amd64) arch=x64 ;;
    arm64|aarch64) arch=arm64 ;;
    *) echo "Unsupported CPU: $(uname -m). Install Node.js 18+ from https://nodejs.org and run this again."; exit 1 ;;
  esac
  ver="$(curl -fsSL "https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt" | sed -n "s/.*node-v\\(22\\.[0-9][0-9.]*\\)-${os}-${arch}.tar.gz.*/\\1/p" | head -1)"
  if [ -z "$ver" ]; then
    echo "Could not download a Node 22 build. Install Node.js 18+ from https://nodejs.org and run this again."
    exit 1
  fi
  url="https://nodejs.org/dist/v${ver}/node-v${ver}-${os}-${arch}.tar.gz"
  tmp="$(mktemp -d)"
  echo "Downloading Node ${ver}…"
  curl -fL "$url" | tar -xz -C "$tmp"
  rm -rf "$HOME/.local/golu-node"
  mkdir -p "$HOME/.local"
  mv "$tmp"/node-v"${ver}"-"${os}"-"${arch}" "$HOME/.local/golu-node"
  rm -rf "$tmp"
  export PATH="$HOME/.local/golu-node/bin:$PATH"
  hash -r || true
  echo "Installed $(node -v)."
}

preserve() {
  PRESERVE_TMP="$(mktemp -d)"
  local rel
  for rel in .env games data/icons data/ideas data/cache data/rated-games data/rated_games.json data/install.json; do
    if [ -e "$DEST/$rel" ]; then
      mkdir -p "$PRESERVE_TMP/$(dirname "$rel")"
      cp -a "$DEST/$rel" "$PRESERVE_TMP/$rel"
    fi
  done
}

restore_preserved() {
  [ -n "${PRESERVE_TMP:-}" ] || return 0
  local rel
  for rel in .env games data/icons data/ideas data/cache data/rated-games data/rated_games.json data/install.json; do
    if [ -e "$PRESERVE_TMP/$rel" ]; then
      mkdir -p "$DEST/$(dirname "$rel")"
      rm -rf "$DEST/$rel"
      cp -a "$PRESERVE_TMP/$rel" "$DEST/$rel"
    fi
  done
  rm -rf "$PRESERVE_TMP"
  PRESERVE_TMP=""
}

tarball_url() {
  local slug="${REPO%.git}"
  slug="${slug#https://github.com/}"
  slug="${slug#http://github.com/}"
  printf 'https://codeload.github.com/%s/tar.gz/refs/heads/%s' "$slug" "$REF"
}

install_tarball() {
  local url tmp src
  url="$(tarball_url)"
  say "Downloading ${url}"
  tmp="$(mktemp -d)"
  curl -fL "$url" | tar -xz -C "$tmp"
  src="$(find "$tmp" -mindepth 1 -maxdepth 1 -type d | head -1)"
  mkdir -p "$DEST"
  # Copy new code over the install. Local data is restored afterwards.
  find "$DEST" -mindepth 1 -maxdepth 1 ! -name '.env' -exec rm -rf {} +
  cp -a "$src"/. "$DEST"/
  rm -rf "$tmp"
}

install_source() {
  if [ -d "$DEST/.git" ]; then
    say "Updating the existing install in ${DEST}"
    preserve
    git -C "$DEST" remote set-url origin "$REPO"
    git -C "$DEST" fetch --depth 1 origin "refs/heads/${REF}:refs/remotes/origin/${REF}"
    git -C "$DEST" checkout -B "$REF" "refs/remotes/origin/${REF}"
    git -C "$DEST" reset --hard "refs/remotes/origin/${REF}"
    restore_preserved
    return
  fi
  if [ -d "$DEST" ] && [ -n "$(ls -A "$DEST" 2>/dev/null || true)" ]; then
    if ! command -v git >/dev/null 2>&1; then
      say "Updating files in ${DEST} (git is not installed, using a tarball)"
      preserve
      install_tarball
      restore_preserved
      return
    fi
  fi
  if ! command -v git >/dev/null 2>&1; then
    say "git is not installed. Downloading a tarball of ${REF}."
    mkdir -p "$DEST"
    install_tarball
    return
  fi
  say "Downloading Golu Studio (${REF}) into ${DEST}"
  rm -rf "$DEST"
  git clone --depth 1 --branch "$REF" --single-branch "$REPO" "$DEST"
}

write_launcher() {
  cat > "$DEST/golu-studio.sh" <<EOF
#!/usr/bin/env bash
cd "\$(dirname "\$0")"
export PATH="\$HOME/.local/golu-node/bin:\$PATH"
exec npm start
EOF
  chmod +x "$DEST/golu-studio.sh"
  cp "$DEST/golu-studio.sh" "$DEST/golu-studio.command"
  chmod +x "$DEST/golu-studio.command"
  mkdir -p "$HOME/.local/bin"
  ln -sfn "$DEST/golu-studio.sh" "$HOME/.local/bin/golu-studio"
}

write_install_mark() {
  if [ -f "$DEST/data/install.json" ]; then return; fi
  mkdir -p "$DEST/data"
  node -e 'const fs=require("fs"); fs.writeFileSync(process.argv[1], JSON.stringify({mode:"teammate", setupComplete:false, installedAt:new Date().toISOString()}, null, 2)+"\n")' "$DEST/data/install.json"
}

check_chrome() {
  local found
  found="$(cd "$DEST" && node -e "process.stdout.write(require('./lib/browser').chromePath()||'')" || true)"
  if [ -n "$found" ]; then
    echo "Chrome found: $found"
  else
    cat <<'EOF'

Chrome or Chromium was not found.
Golu uses it to record mockup GIFs and to check the playable games it writes.
Install Google Chrome (https://www.google.com/chrome/) or Chromium, then start Golu again.
You can still open the shelf and pick an AI without it.
If Chrome is installed somewhere else, set CHROME_PATH in ~/GoluStudio/.env.

EOF
  fi
}

say "Golu Studio installer"
ensure_node
install_source
say "Installing dependencies (npm install)"
(cd "$DEST" && npm install --no-audit --no-fund)
write_install_mark
write_launcher
check_chrome
say "Fetching store icons in the background (the shelf still works if some are missing)"
(cd "$DEST" && nohup node scripts/fetch-icons.js >"$DEST/data/icon-fetch.log" 2>&1 || true) &
disown || true
echo "Start Golu again later with:"
echo "  $DEST/golu-studio.sh"
echo "  or, if ~/.local/bin is on your PATH: golu-studio"
if [ "${GOLU_NO_START:-}" = "1" ]; then
  say "Install finished. GOLU_NO_START=1, so the app was not started."
  exit 0
fi
PORT="${PORT:-5173}"
if curl -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
  say "Golu Studio is already running at http://localhost:${PORT}"
  open_url "http://localhost:${PORT}"
  exit 0
fi
say "Starting Golu Studio at http://localhost:${PORT}"
cd "$DEST"
exec npm start
