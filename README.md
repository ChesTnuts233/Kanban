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

## 让 AI 节点读取工程

在任务说明或提示词里写：**请读取 "/绝对路径/我的工程"，根据源码整理架构说明。** 连接 AI 节点并运行，确认弹窗中的目录和模型服务商。带空格的路径请加双引号。第一次授权后，在同一次应用会话、同一服务商下可用 `./src` 等相对路径。每次运行限定一个目录或文件。

普通生成与工程读取均由随应用安装的 OpenCode 执行；Kanban 不调度模型轮次，也不保留内置生成回退。Sub2API 使用 Responses，其他提供商使用所选协议。模型服务不可用、协议不兼容或运行超时，均保留原节点；不会换服务商发送资料。仅获取模型列表仍由设置界面直接访问服务商。

OpenCode 在独立的临时目录运行，不加载工程配置或第三方插件。每次授权只开放三个只读工具：列目录、搜索文本、分段读文件；未授权不提供工程工具。被读取的内容会发送给所选服务商，文件名过滤不能识别正文里的秘密。Console 显示工具活动，以及 Responses 服务商实际返回的公开摘要；没有摘要时会明确提示。成功后只更新已连接的输出。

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

macOS 独立版支持从 Finder 双击 `.kanban` 工程，或通过「打开方式 → Kanban」载入。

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

## 发布 GitHub Release

推送与 `package.json` 版本一致的 `v*` 标签会触发 `.github/workflows/release.yml`。工作流在 Windows 和 macOS 上运行测试，构建 Windows x64 安装包以及 macOS Apple Silicon / Intel 的 DMG、ZIP，随后创建 GitHub Release，并上传安装包与 `SHA256SUMS.txt`。

```sh
git tag v1.5.1
git push origin v1.5.1
```

标签必须严格等于 `v<package.json version>`；不匹配时发布会在构建前停止。未配置代码签名时仍可生成安装包，但 Windows 与 macOS 会显示未签名应用的安全提示。
