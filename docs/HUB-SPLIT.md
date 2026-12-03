# Kanban、HUB、HTML Editor 模块与接口

> 2026-12-04：原 DocMap Canvas 正式命名为 **Kanban**，界面已迭代为基础思维导图。当前画布、数据模型、独立安装包构建和操作说明见 [KANBAN.md](KANBAN.md)。下文 HUB 能力和 HTML 目录合同已统一更新为 `dev.kanban.app` 与 `dev.kanban.editor`。

源码提供两个独立的 Electron 工具进程。Kanban 不加载 GrapesJS，也没有编辑工作台；HTML Editor 不加载节点图控制器，也不维护自己的页面目录。两个工具经真实 HUB SDK 通信，各自的 Node provider 只负责本工具的 GUI 生命周期与受限转发。

## 调用关系

```mermaid
sequenceDiagram
    participant C as Kanban 思维导图
    participant H as HUB
    participant E as HTML Editor
    participant P as Cindy HTML 预览
    C->>H: dev.kanban.editor.open({action:"open",nodeId})
    H->>E: 按需启动工具 / tool.invoke
    E->>H: dev.kanban.app.library(find / list)
    H->>C: 取得页面引用
    C-->>H: 节点与本机文件路径
    H-->>E: 页面引用
    E->>E: 未保存检查、读取工程、载入 GrapesJS
    E-->>H: {status:"ready",path,documentId}
    H-->>C: 打开结果
    E->>E: 修改 / 撤销 / 保存页面
    E-->>P: 只读 HTML 实时同步
    E->>H: dev.kanban.app.library(register)
    H->>C: 单点写入目录
    E->>H: 发布 dev.kanban.editor.saved
    H-->>C: 保存事件、刷新节点
```

Node IPC 仅连接同一工具的 provider 与 Electron 主进程；Electron IPC 仅连接主进程与其受信任页面。Kanban 没有 Editor 的进程启动路径，跨工具的打开、快照、目录注册和连接修改必须经过 HUB。

## 模块职责与接口

| 模块 | 主要文件 | 作用与接口 |
|---|---|---|
| Kanban 主进程 | `electron/kanban-main.cjs` | 目录唯一写入者，处理节点、关系、归档、HTML 发布；实现 `dev.kanban.app.open`、`dev.kanban.app.library` 及独立应用模式 |
| Kanban 画布 | `renderer/kanban.html`、`kanban-app.js` | 单击选中、框选、树分支、关系线；`openEditor({action,nodeId,...})` 经主进程进入 HUB |
| 关系编辑 | `renderer/relations.js` | Kanban 管关系图，Editor 只装配“连接页面”对话框；目录操作在 Kanban，页面元素快照在 Editor |
| 页面目录 | `electron/library.cjs` | `list/find/register/rename/move/remove/connect/disconnect`；串行写 `page-library.json`；移除节点不删除页面文件 |
| HUB provider | `hub/provider.mjs`、两份 `hub.tool.toml` | HUB 的 hello/register/invoke/event/cancel 协议；按需启动本工具 GUI，确认就绪、拒绝并发切页，不重放失败业务请求 |
| HUB SDK | `hub/sdk/` | 从现有 HUB TypeScript SDK 转换为 JavaScript；保留 MIT 许可与源文件 SHA256 |
| 工具内部通道 | `electron/tool-channel.cjs` | `call(method,input) / handle(method,fn)`，关联请求、超时、断线清理；不提供任意代码执行 |
| Editor 主进程 | `electron/main.cjs`、`editor-tool.cjs` | 编辑窗口、文件读写、未保存确认、冲突保护、模型配置、AI 与预览；工具模式加载 `editor.html` |
| Editor 目录适配 | `electron/hub-editor-library.cjs` | Editor 写页面文件，目录操作转为 `dev.kanban.app.library`；不实例化本地 PageLibrary |
| GrapesJS 工作台 | `renderer/editor.html`、`app.js` | 载入页面、选区、属性编辑、撤销、AI 修改；`loadDocument` 只改变 Editor 当前文档 |
| 页面序列化 | `renderer/tool-serialization.js` | `project(page) / page(project,id)`；无界面 GrapesJS 快照，由 Editor 执行 |
| 工程包 | `renderer/bundles.js`、`electron/editorhtml.cjs` | Kanban 管理 .editorhtml ZIP、层级、连接与源码附件；HTML 快照经 HUB 委托 Editor 生成 |
| 文件与草稿 | `electron/storage.cjs` | `readProject/validateProject/atomicWrite/fingerprint/Store`；原子保存、备份、外部修改检测、异常恢复 |
| AI | `electron/ai.cjs` | `runAI(config,request,signal)`；OpenAI 兼容接口、当前页/选区修改、取消，由 Editor 使用 |
| HTML 导入与发布 | `electron/html.cjs`、`export.cjs`、`interaction.cjs` | 导入 HTML、内嵌资源、输出独立 HTML 与关联页面；生成编辑模型归 Editor，关系归 Kanban |
| Cindy 实时预览 | `electron/live-preview.cjs`、`renderer/live-preview-client.js` | Editor 提供只读回环 HTTP 页面，修改后更新；Cindy 保留评论、截图及暂停同步流程 |
| 界面设计 | `electron/ui-design.cjs`、`frontend-project.cjs`、`renderer/views/` | 工作台、节点图、设置、弹窗可作为设计工程编辑；设计稿不自动覆盖运行中的应用源码 |

## HUB 公开能力

清单与 JSON Schema 位于 `hub/kanban/`、`hub/editor/`。工具版本为 `1.0.0`，与应用/安装包版本独立。以下名称均为完整能力名。

### dev.kanban.editor.open

打开已登记节点：`{"action":"open","nodeId":"节点 ID"}`。

| action | 参数 | 行为 |
|---|---|---|
| `new` | `name?`、`parentId?` | Editor 建立页面文件，经 HUB 注册到 Kanban 并打开 |
| `demo` | `name?`、`parentId?` | 建立示例页面，走同一注册链 |
| `file` | 无 | Editor 显示打开工程对话框，打开并登记单页工程 |
| `import` | 无 | Editor 导入 HTML，转换为可编辑页面后登记 |
| `settings` | 无 | 打开独立 Editor 的模型设置 |
| `design` | `screenId` | 打开 workspace/home/settings 的可编辑界面设计 |

返回 `{status:"ready",path,documentId}`；用户放弃切页返回 `status:"cancelled"`，保留原文档。首次只打开设置时 path 可为 null。重复打开当前文件只聚焦窗口，不重载未保存内容。另一项打开操作正在运行、Editor 正在执行 AI/文件操作或有弹窗时，返回错误，完成当前操作后可重试。

只有模型载入并完成布局后才返回 ready，不把 spawn 成功当作打开成功；不代表外链图片等所有网络资源都已加载。

### dev.kanban.editor.render

输入 `{jobPath:"交换目录中的 UUID.job.json"}`；任务文件 `{items:[{id,project} 或 {id,page}]}`；输出文件 `{items:[{id,project,page}]}`；返回 `{resultPath}`。

项目内容经同机文件交换，RPC 只传路径，避免超过 HUB 帧大小。Editor 验证真实路径位于交换目录、任务不超过 64 MB、页面不超过 200 个；Kanban 完成后清理本次文件。快照使用独立 headless GrapesJS，不替换当前工作台文档。

### dev.kanban.app.open

输入 `{}`，打开或聚焦 Kanban，返回 `{status:"ready"}`。Editor 的“打开 Kanban”经此能力调用，不把自己的页面切换成节点图。

### dev.kanban.app.library

输入 `{method:"find",args:["节点 ID"]}`。

| method | args | 输出/作用 |
|---|---|---|
| list | `[]` | 节点数组，含文件缺失状态 |
| links | `[]` | 点击连接数组 |
| find | `[id]` | 节点引用：id、path、name、parentId 等 |
| register | `[absolutePath,name,parentId?]` | 注册或更新节点；已有别名保留 |
| rename | `[id,name]` | 设置节点别名 |
| move | `[id,parentId或null]` | 更新父子分组，拒绝回环 |
| remove | `[id]` | 移除节点引用，文件保留 |
| connect | `[{id?,sourceId,elementId,targetId,label}]` | 新增或更新点击跳转关系 |
| disconnect | `[linkId]` | 移除点击跳转关系 |

### 事件与生命周期

- `dev.kanban.editor.saved`：`{nodeId,path,name,stamp}`，实际写入并登记后发布。Kanban 校对节点与路径后刷新。目录注册本身也触发刷新，不把事件当持久化数据库。
- `dev.kanban.app.keepalive` / `dev.kanban.editor.keepalive`：输入 `{}`，输出 `{alive:boolean}`。GUI 存活期间每 30 秒向 HUB 续租，适用于默认 15 分钟空闲回收。自定义 HUB 的空闲回收应长于续租周期。
- SDK 的 `client.invoke()` 返回 `{output:业务结果}`；`hub call --json` 输出业务结果；Renderer IPC 返回 `{ok,data}` 或 `{ok:false,error}`。
- HUB token 仅在 Node provider 中，启动 Electron 前从子进程环境移除；Renderer 只获得白名单 IPC。
- 取消和超时不自动重放。未提交切页检查取消状态；已落盘文件不会因超时冒险删除。HUB 显式停止会回收工具进程树，应先保存并关闭编辑窗口；草稿用于异常恢复。

## 启动与数据位置

需要已构建的真实 HUB CLI，hubd 与 hub 保持配套；Node/Electron 使用本项目依赖。

```powershell
# 首次配置；替换为实际 HUB CLI 路径，默认新建本项目隔离的 HUB_HOME。
node scripts/start-hub.cjs --hub 'C:\tools\HUB\hub.exe' --prepare-only
npm start
```

当前工作区已写好本机配置，直接 `npm start` 或双击原有“启动编辑器”脚本即可启动双工具版。被 Git 忽略的 `.kanban-hub/` 保存：

- `local.json`：所选 HUB CLI 与 HUB_HOME，不含 token。
- `tools/`：按本机路径生成的两份开发入口。
- `data/kanban/`：思维导图、节点目录、导入的多页工程。
- `data/editor/`：Editor 新建页面、草稿、模型设置与最近文件。
- `exchange/`：页面快照临时交换文件。
- `hub-home/`：本项目隔离 HUB 实例的登记与运行数据。

接入已经在使用的 HUB，显式传 `--home <对应 HUB_HOME>`，或者设置 HUB_HOME。脚本只登记本项目两个工具，不自动停止或重启该实例。只有显式运行 `node scripts/start-hub.cjs --stop` 才停止当前配置对应的 HUB。

旧单页工程可用“打开工程”登记，旧 .editorhtml 可在 Kanban 导入。原集成版用户目录不自动迁移或覆盖。`npm run start:legacy` 保留旧入口作兼容验证。

## 验证与边界

2026-11-30 在 Windows 上使用真实 HUB CLI/daemon、真实 Electron 验证：

- Canvas 无 GrapesJS、无工作台、无页面保存 IPC；Editor 无节点图；两个 Electron 主进程 PID 不同。
- Canvas 经 HUB 创建并打开页面，保存事件实际经 HUB 送达并更新节点。
- 重复打开保留未保存内容；取消与真实 HUB 超时不切页，之后仍可保存。
- 快照隔离、.editorhtml 打包与导入；Editor 经 HUB 保存关系并刷新 Canvas。
- Editor 的 Cindy HTML 预览可访问；关闭 Editor 后 Canvas 继续使用，再次打开重新拉起 Editor。
- 原有 40 项单元测试、框选、工程包和实时预览回归通过。

设置 HUB_EXECUTABLE 后运行 `npm run test:hub`。测试使用自己的隔离 HUB_HOME，结束后仅停止该实例，不访问用户已有 HUB 数据。

本次是源码开发工具拆分。现有 release 安装包与 Electron Builder 单应用打包仍为旧集成版，尚未制作双工具独立安装包；Mac 实机及跨电脑调用未验证。开发入口依赖本仓库与 Electron，不是可直接分发的 HUB 安装包。路径型资源合同目前仅支持同机；跨机需改为资源存储引用。
