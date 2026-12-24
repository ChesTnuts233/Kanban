#!/usr/bin/env bash
# 编译并注册 macOS 无窗口智能分流应用 ~/Applications/Kanban HTML Router.app
# 规则：仅 *.kanban.html（及 .kanban / .docmap）转交 Kanban.app，其余 *.html / *.htm 转交原默认浏览器。
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "此脚本仅适用于 macOS。" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
ARCH="$(uname -m)"
if [[ "$ARCH" == "arm64" ]]; then
  TARGET="arm64-apple-macos12.0"
else
  TARGET="x86_64-apple-macos12.0"
fi

CHECK_COMPILE=0
KANBAN_APP="/Applications/Kanban.app"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --check-compile)
      CHECK_COMPILE=1; shift ;;
    --kanban-app)
      KANBAN_APP="$2"; shift 2 ;;
    *)
      echo "未知参数: $1" >&2
      exit 1 ;;
  esac
done

TMP_BIN="$(mktemp -t KanbanHtmlRouter.XXXXXX)"
TMP_CACHE="$(mktemp -d -t swift-module-cache.XXXXXX)"
cleanup() {
  rm -rf "$TMP_BIN" "$TMP_CACHE"
}
trap cleanup EXIT

/usr/bin/swiftc -O \
  -target "$TARGET" \
  -module-cache-path "$TMP_CACHE" \
  -framework AppKit \
  -framework CoreServices \
  -framework UniformTypeIdentifiers \
  "$SCRIPT_DIR/KanbanHtmlRouter.swift" \
  -o "$TMP_BIN"

if [[ "$CHECK_COMPILE" -eq 1 ]]; then
  echo "PASS KanbanHtmlRouter 编译通过 ($TARGET)。"
  exit 0
fi

APP_DIR="$HOME/Applications/Kanban HTML Router.app"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"
cp "$SCRIPT_DIR/Info.plist" "$APP_DIR/Contents/Info.plist"
cp "$TMP_BIN" "$APP_DIR/Contents/MacOS/KanbanHtmlRouter"
chmod 755 "$APP_DIR/Contents/MacOS/KanbanHtmlRouter"
if [[ -f "$REPO_ROOT/assets/icon.icns" ]]; then
  cp "$REPO_ROOT/assets/icon.icns" "$APP_DIR/Contents/Resources/icon.icns"
fi

codesign --force --deep --sign - "$APP_DIR"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP_DIR"
"$APP_DIR/Contents/MacOS/KanbanHtmlRouter" --register-default --kanban-app "$KANBAN_APP"
