# Kanban (dev.kanban.app)

Kanban 是独立运行在 HUB 四目录架构（`<HUB_HOME>/repos/dev.kanban.app`）下的思维导图与节点画布工具，同时支持直接打包为 Windows / macOS 独立桌面应用。

- **HUB 工具 ID**：`dev.kanban.app`
- **公开能力**：`open`（拉起/置顶窗口，支持开发态 `devTools` 选项）、`library`（节点与交互关系唯一目录写入）、`keepalive`（常驻续租）
- **画布工作流**：支持思维导图主题树、**素材节点 → AI 节点 → HTML 输出页面** 连线编排；右键 HTML 输出节点选择「编辑 HTML 页面」可经 HUB 在 `dev.kanban.editor` 中打开同一份工程继续编辑。
- **协作工具**：经 HUB 调度 `dev.kanban.editor`（HTML Editor）打开或生成 HTML 页面快照，自身不加载 GrapesJS。
- **数据与缓存隔离**：运行期严格读写 `HUB_TOOL_DATA_DIR`（`userdata/dev.kanban.app/{dev,release}`）与 `HUB_TOOL_CACHE_DIR`。

## Debug 快速启动

默认自动打开独立 **DevTools** 窗口，并将调试数据与日志分别写入 `<HUB_HOME>/userdata/dev.kanban.app/dev` 与 `<HUB_HOME>/cache/tools/dev.kanban.app/dev/debug-logs`（保持 `repos/` 源码仓零污染）。

### Windows（PowerShell / 双击启动）

- 双击 `Start-Kanban-Debug.cmd`，或在终端执行：

```powershell
./Start-KanbanDebug.ps1                   # 独立 Debug 模式启动（含独立 DevTools）
./Start-KanbanDebug.ps1 -Restart          # 结束旧实例并加载最新代码重启
./Start-KanbanDebug.ps1 -WithHub          # 经 HUB 联调模式启动（可联动打开 HTML Editor）
./Start-KanbanDebug.ps1 -WithHub -Restart # 热重启 Kanban 进程后经 HUB 重新拉起（不中断 hubd）
./Start-KanbanDebug.ps1 -NoDevTools       # 启动但不自动弹出 DevTools
./Start-KanbanDebug.ps1 -CheckOnly        # 仅检查环境、依赖与清单
```

### macOS / Linux（Shell / Finder 双击启动）

- Finder 双击 `Start-Kanban-Debug.command`，或在终端执行：

```sh
./start-kanban-debug.sh                   # 独立 Debug 模式启动（含独立 DevTools）
./start-kanban-debug.sh --restart         # 结束旧实例并加载最新代码重启
./start-kanban-debug.sh --hub             # 经 HUB 联调模式启动（可联动打开 HTML Editor）
./start-kanban-debug.sh --hub --restart   # 热重启 Kanban 进程后经 HUB 重新拉起（不中断 hubd）
./start-kanban-debug.sh --no-devtools     # 启动但不自动弹出 DevTools
./start-kanban-debug.sh --check-only      # 仅检查环境、依赖与清单
```

## 常用命令

```sh
npm run debug             # Windows Debug 快速启动
npm run debug:mac         # macOS / Linux Debug 快速启动
npm test                  # 单元测试
npm run test:standalone   # 独立桌面模式 Electron E2E 测试
npm start                 # 独立桌面模式普通启动
npm run build:win         # 构建 Windows 安装包 Kanban-Setup-<ver>-x64.exe
npm run build:mac:arm64   # 构建 macOS Apple Silicon 安装包 Kanban-<ver>-arm64.dmg
```
