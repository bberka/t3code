#!/usr/bin/env bash
set -euo pipefail

# Builds this fork and installs it into /opt/t3code-nightly-bin.
# Usage:
#   ./scripts/fork-install-local.sh              # Build web+server+desktop and update resources/app.asar (fast, no Rust needed)
#   ./scripts/fork-install-local.sh --skip-build # Repack & install using existing dist/ outputs
#   ./scripts/fork-install-local.sh --build-only # Build & pack .fork-dist/app.asar without touching /opt (no sudo)
#   ./scripts/fork-install-local.sh --full       # Full electron-builder dir build (requires cargo/rustc) + full /opt sync

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
INSTALL_DIR="/opt/t3code-nightly-bin"
OUT_DIR="$REPO_DIR/.fork-dist"
MODE="asar"
SKIP_BUILD=0
BUILD_ONLY=0

for arg in "$@"; do
  case "$arg" in
    --full) MODE="full" ;;
    --skip-build) SKIP_BUILD=1 ;;
    --build-only) BUILD_ONLY=1 ;;
    *) echo "Unknown argument: $arg" >&2; exit 1 ;;
  esac
done

cd "$REPO_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"

if [[ "$MODE" == "full" ]]; then
  echo "==> Running full Linux unpacked desktop build into $OUT_DIR..."
  rm -rf "$OUT_DIR"
  BUILD_ARGS=(--platform linux --target dir --arch x64 --output-dir "$OUT_DIR")
  [[ "$SKIP_BUILD" -eq 1 ]] && BUILD_ARGS+=(--skip-build)
  node scripts/build-desktop-artifact.ts "${BUILD_ARGS[@]}"

  UNPACKED_DIR="$OUT_DIR/linux-unpacked"
  if [[ "$BUILD_ONLY" -eq 1 ]]; then
    echo "Built full unpacked app at $UNPACKED_DIR"
    exit 0
  fi

  if [[ -f "$INSTALL_DIR/resources/app.asar" ]]; then
    sudo cp "$INSTALL_DIR/resources/app.asar" "$INSTALL_DIR/resources/app.asar.bak-$STAMP"
  fi
  sudo rsync -a --delete \
    --exclude 'resources/app.asar.bak-*' \
    "$UNPACKED_DIR/" "$INSTALL_DIR/"
else
  if [[ "$SKIP_BUILD" -eq 0 ]]; then
    echo "==> Building web, server, and desktop bundles..."
    pnpm run build:desktop
  fi

  STAGE_DIR="$OUT_DIR/stage"
  BUILT_ASAR="$OUT_DIR/app.asar"
  rm -rf "$OUT_DIR"
  mkdir -p "$STAGE_DIR"

  echo "==> Extracting base app.asar and overlaying fork build..."
  pnpm --filter @t3tools/scripts exec node -e '
    import("@electron/asar").then(async ({ extractAll, createPackageWithOptions }) => {
      const [repoDir, baseAsar, stageDir, outAsar] = process.argv.slice(1);
      extractAll(baseAsar, stageDir);
      const { execFileSync } = await import("node:child_process");
      execFileSync("rsync", ["-a", "--delete", "--exclude", "*.map", `${repoDir}/apps/desktop/dist-electron/`, `${stageDir}/apps/desktop/dist-electron/`], { stdio: "inherit" });
      execFileSync("rsync", ["-a", "--delete", "--exclude", "*.map", `${repoDir}/apps/server/dist/`, `${stageDir}/apps/server/dist/`], { stdio: "inherit" });
      await createPackageWithOptions(stageDir, outAsar, { unpackDir: "{*.node,*.so,*.so.*}" });
    }).catch((err) => { console.error(err); process.exit(1); });
  ' "$REPO_DIR" "$INSTALL_DIR/resources/app.asar" "$STAGE_DIR" "$BUILT_ASAR"

  rm -rf "$STAGE_DIR"
  ls -lh "$BUILT_ASAR"

  if [[ "$BUILD_ONLY" -eq 1 ]]; then
    echo "Packed fork app.asar at $BUILT_ASAR"
    exit 0
  fi

  echo "==> Backing up existing app.asar and installing new bundle (requires sudo)..."
  sudo cp "$INSTALL_DIR/resources/app.asar" "$INSTALL_DIR/resources/app.asar.bak-$STAMP"
  sudo cp "$BUILT_ASAR" "$INSTALL_DIR/resources/app.asar"
fi

echo ""
echo "Done! Installed fork build into $INSTALL_DIR."
echo "Fully quit T3 Code (tray icon -> Quit, or Ctrl+Q) and relaunch it to load the new build."
