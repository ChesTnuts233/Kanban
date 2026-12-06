#!/usr/bin/env bash
# macOS / Linux Kanban Debug 快速启动脚本（默认打开独立 DevTools，支持 --hub 联调与 --restart 热重启）
set -euo pipefail

# 兼容 macOS Finder 双击 .command 时精简的 PATH
for extra_bin in /opt/homebrew/bin /usr/local/bin; do
  if [[ -d "$extra_bin" && ":$PATH:" != *":$extra_bin:"* ]]; then
    export PATH="$extra_bin:$PATH"
  fi
done

INSTALL_DEPS=0
NO_DEVTOOLS=0
WITH_HUB=0
RESTART=0
CHECK_ONLY=0
WAIT_EXIT=0
DATA_DIR=""
HUB_BIN="${HUB_EXECUTABLE:-}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --install|-InstallDependencies)
      INSTALL_DEPS=1; shift ;;
    --no-devtools|-NoDevTools)
      NO_DEVTOOLS=1; shift ;;
    --hub|-WithHub)
      WITH_HUB=1; shift ;;
    --restart|-Restart)
      RESTART=1; shift ;;
    --check-only|-CheckOnly)
      CHECK_ONLY=1; shift ;;
    --wait|-Wait)
      WAIT_EXIT=1; shift ;;
    --data-dir|-DataDirectory)
      DATA_DIR="${2:?缺少目录参数}"; shift 2 ;;
    --hub-bin|-HubExecutable)
      HUB_BIN="${2:?缺少 hub 可执行文件路径}"; shift 2 ;;
    -h|--help)
      echo "用法: ./start-kanban-debug.sh [--restart] [--hub] [--no-devtools] [--check-only] [--wait] [--install] [--data-dir <dir>] [--hub-bin <path>]"
      exit 0 ;;
    *)
      echo "未知参数: $1" >&2; exit 2 ;;
  esac
done

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
PARENT_DIR="$(dirname "$PROJECT_ROOT")"
DETECTED_HUB_HOME=""
if [[ "$(basename "$PARENT_DIR")" == "repos" ]]; then
  DETECTED_HUB_HOME="$(dirname "$PARENT_DIR")"
fi

if [[ -z "$DATA_DIR" ]]; then
  if [[ -n "$DETECTED_HUB_HOME" ]]; then
    DATA_DIR="$DETECTED_HUB_HOME/userdata/dev.kanban.app/dev"
  else
    DATA_DIR="$PROJECT_ROOT/.debug/userdata"
  fi
elif [[ "$DATA_DIR" != /* ]]; then
  DATA_DIR="$PROJECT_ROOT/$DATA_DIR"
fi

if [[ -n "$DETECTED_HUB_HOME" ]]; then
  LOG_DIR="$DETECTED_HUB_HOME/cache/tools/dev.kanban.app/dev/debug-logs"
else
  LOG_DIR="$PROJECT_ROOT/.debug/logs"
fi

if ! command -v node >/dev/null 2>&1; then
  echo "错误：未找到 node，请安装 Node.js >= 22.12.0。" >&2
  exit 1
fi

node -e 'const [major,minor]=process.versions.node.split(".").map(Number);if(major<22||(major===22&&minor<12)){console.error("需要 Node.js >= 22.12.0");process.exit(1)}'

cd "$PROJECT_ROOT"
if [[ "$INSTALL_DEPS" -eq 1 ]]; then
  npm ci
fi

if [[ "$(uname -s)" == "Darwin" ]]; then
  ELECTRON_BIN="$PROJECT_ROOT/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
else
  ELECTRON_BIN="$PROJECT_ROOT/node_modules/electron/dist/electron"
fi
PROVIDER_ENTRY="$PROJECT_ROOT/provider.mjs"

if [[ ! -x "$ELECTRON_BIN" ]]; then
  echo "错误：缺少本机 Electron 依赖，请运行 ./start-kanban-debug.sh --install" >&2
  exit 1
fi

node -e 'for(const name of ["fflate","linkedom"]){require.resolve(name)}'

stop_kanban_processes() {
  local include_provider="${1:-0}"
  pkill -f "$ELECTRON_BIN" >/dev/null 2>&1 || true
  if [[ "$include_provider" -eq 1 ]]; then
    pkill -f "$PROVIDER_ENTRY" >/dev/null 2>&1 || true
  fi
  sleep 0.3
}

echo "源码目录：$PROJECT_ROOT"
echo "调试数据：$DATA_DIR"
echo "日志目录：$LOG_DIR"

if [[ "$WITH_HUB" -eq 1 ]]; then
  ACTIVE_HUB_HOME="${HUB_HOME:-${DETECTED_HUB_HOME:-$HOME/.hub}}"
  if [[ -z "$HUB_BIN" && -n "$DETECTED_HUB_HOME" ]]; then
    TARGET_BASE="$(cd "$DETECTED_HUB_HOME/../.." && pwd -P)"
    for cand in "$TARGET_BASE/c04-target/debug/hub" "$TARGET_BASE/debug/hub"; do
      if [[ -x "$cand" ]]; then
        HUB_BIN="$cand"
        break
      fi
    done
  fi
  if [[ -z "$HUB_BIN" ]] && command -v hub >/dev/null 2>&1; then
    HUB_BIN="$(command -v hub)"
  fi
  if [[ -z "$HUB_BIN" || ! -x "$HUB_BIN" ]]; then
    echo "错误：未找到 hub 可执行文件，请传 --hub-bin <path> 或去掉 --hub 使用独立调试模式。" >&2
    exit 1
  fi
  echo "HUB 模式：$HUB_BIN (HUB_HOME=$ACTIVE_HUB_HOME)"
  if [[ "$CHECK_ONLY" -eq 1 ]]; then
    HUB_HOME="$ACTIVE_HUB_HOME" "$HUB_BIN" dev validate "$PROJECT_ROOT"
    echo "PASS Kanban Debug（HUB 联调模式）环境与清单检查通过。"
    exit 0
  fi
  if [[ "$RESTART" -eq 1 ]]; then
    stop_kanban_processes 1
  fi
  export HUB_HOME="$ACTIVE_HUB_HOME"
  export STUDIO_DEBUG="1"
  export STUDIO_DEBUG_DEVTOOLS="$([[ "$NO_DEVTOOLS" -eq 1 ]] && echo 0 || echo 1)"
  "$HUB_BIN" start >/dev/null
  "$HUB_BIN" dev link "$PROJECT_ROOT" >/dev/null
  OPEN_INPUT="$([[ "$NO_DEVTOOLS" -eq 1 ]] && echo '{}' || echo '{"devTools":true}')"
  OUT="$("$HUB_BIN" call dev.kanban.app.open --input "$OPEN_INPUT")"
  echo "已通过 HUB 拉起 Kanban Debug：$OUT"
  exit 0
fi

if [[ "$CHECK_ONLY" -eq 1 ]]; then
  echo "PASS Kanban Debug 启动环境检查通过。"
  exit 0
fi

if [[ "$RESTART" -eq 1 ]]; then
  stop_kanban_processes 0
fi

mkdir -p "$DATA_DIR" "$LOG_DIR"
RUN_ID="$(date +%Y%m%d-%H%M%S)-$$"
STDOUT_LOG="$LOG_DIR/$RUN_ID.stdout.log"
STDERR_LOG="$LOG_DIR/$RUN_ID.stderr.log"

unset ELECTRON_RUN_AS_NODE STUDIO_TEST_USER_DATA STUDIO_TOOL_ROLE
export STUDIO_DEBUG="1"
export STUDIO_DEBUG_USER_DATA="$DATA_DIR"
export STUDIO_DEBUG_LOG_DIR="$LOG_DIR"
export STUDIO_DEBUG_DEVTOOLS="$([[ "$NO_DEVTOOLS" -eq 1 ]] && echo 0 || echo 1)"

if [[ "$WAIT_EXIT" -eq 1 ]]; then
  echo "前台运行 Kanban Debug（日志同步写入 $LOG_DIR）..."
  "$ELECTRON_BIN" "$PROJECT_ROOT" > >(tee "$STDOUT_LOG") 2> >(tee "$STDERR_LOG" >&2)
else
  nohup "$ELECTRON_BIN" "$PROJECT_ROOT" >"$STDOUT_LOG" 2>"$STDERR_LOG" </dev/null &
  PID=$!
  echo "已发起 Kanban Debug 启动（PID $PID）。重开最新代码可加 --restart。"
  echo "标准输出：$STDOUT_LOG"
  echo "错误日志：$STDERR_LOG"
fi
