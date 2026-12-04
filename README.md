# Kanban (dev.kanban.app)

Kanban 是独立运行在 HUB 四目录架构（`<HUB_HOME>/repos/dev.kanban.app`）下的思维导图与节点画布工具，同时支持直接打包为 Windows / macOS 独立桌面应用。

- **HUB 工具 ID**：`dev.kanban.app`
- **公开能力**：`open`（拉起/置顶窗口，支持开发态 `devTools` 选项）、`library`（节点与交互关系唯一目录写入）、`keepalive`（常驻续租）
- **画布与 AI 节点工作流**：
  - **输入节点**（`kind: "input"`）：支持 **任务说明**、**提示词 (Prompt)**、**文本内容 / 素材** 三种角色，可直接输入或从本地文本/代码文件导入。
  - **AI 节点**（`kind: "ai"`）：内部严格仅保存 **模型提供商**、**选择的模型** 与 **模型参数**（`temperature`、`topP`、`maxTokens`、`reasoningEffort`、`timeoutSeconds`）；服务商 Base URL、API Key（本机加密存储，不落入 `.kanban` 文件）与 `/models` 列表拉取统一在顶栏「模型服务 → 模型服务商设置…」中管理。
  - **输出文档节点**（限定为 **HTML 页面** 与 **Markdown 文档**）：点击 AI 节点「运行生成 HTML 页面 / Markdown 文档」真实调用模型产出（也保留离线手动新建输出）；HTML 输出可右键经 HUB 在 `dev.kanban.editor` 中打开同一份工程编辑，Markdown 输出内置安全渲染预览、对照编辑与 `.md` 导出。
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
