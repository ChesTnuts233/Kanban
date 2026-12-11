# Kanban 基础思维导图

2026-12-04：原 DocMap Canvas 正式命名为 **Kanban**，采用自绘窗口栏和全窗口思维画布。没有首页卡片、侧栏或常驻画布工具栏；窗口栏提供「文件 / 操作 / 属性 / 视图」与窗口控制。

## 基本操作

- 空白处右键新建主题；节点右键新建子主题或同级主题。创建主题不启动 HTML Editor。
- 单击选中；Ctrl / Command / Shift 单击增减选择；空白处拖动框选。多选后单击某个节点恢复单选。
- 拖动节点移动整条分支；拖到其他节点上调整父级，并自动放到父节点旁边。不能连成父子回环。
- 从节点右侧圆点拖到另一个节点，建立虚线关系；也可右键「连接到…」。关系线与父子树、HTML 页面点击跳转分别存储。
- 右键折叠 / 展开分支，或点击节点旁折叠标记。右键关系线可删除它。
- 双击普通主题或 F2 重命名；关联 HTML 的节点双击经 HUB 打开 Editor。普通主题右键「打开 HTML 编辑器」会新建 HTML 页面并关联原主题。
- 滚轮缩放；空格加左键或中键拖动平移；Ctrl+0 适应画布，Ctrl+1 实际大小。
- Ctrl+Z 撤销，Ctrl+Shift+Z / Ctrl+Y 重做；Delete 删除选择。删除主题不删除 HTML 文件，子主题提升到原父级。
- 属性菜单修改节点名称、颜色和备注。

## 数据和模块

- `renderer/mindmap-model.js`：纯数据模型、父子回环和连线校验、折叠可见性、删除与自动排列。Node 与 Renderer 共用。
- `electron/mindmap-store.cjs`：串行、带修订号的原子写入与旧页面目录迁入；损坏文件拒绝覆盖。
- `renderer/kanban-app.js`：画布、菜单、指针交互、80 步会话内撤销重做、HUB 编辑器入口。
- `renderer/mindmap.css`：Kanban 独立样式，不依赖 GrapesJS 或旧首页样式。
- `electron/kanban-archive.cjs`：单一 `.kanban` 工程文件归档与解包（`kanban-project` v2 ZIP 容器 + `manifest.json` SHA-256 完整性清单校验，自动识别并向后兼容旧版纯 JSON `.kanban` / `.docmap`）。
- `electron/kanban-main.cjs` / `kanban-preload.cjs`：无边框窗口控制、独立桌面与 HUB 双模式、受信任 IPC、单一 `.kanban` 工程文件（新建 / 打开 / 保存 / 另存为）；保留 HUB 目录及 `.editorhtml` 工程包接口。

每次编辑会自动持久化到 Kanban 默认用户数据目录（`mindmap.json` 与 `page-library.json`）；当通过「文件 → 打开工程 (.kanban)… / 保存工程 / 工程另存为…」绑定 `.kanban` 工程文件后，「保存工程」（`Ctrl/Cmd + S`）会直接将该项目的全部数据原子同步到同一份 `.kanban` 文件中：

1. **思维导图结构**：全部从左到右树形节点、坐标、颜色、折叠状态、悬停简介（`summary`）、附加备注（`note`）、`pageId` 关联与跨节点关系连线（`edges`）。
2. **节点 AI 工作台内容**：全部多输入子节点（`task` / `prompt` / `text` 及导入源码文本）、模型参数（`ai.config`，严禁包含任何 API Key 密钥凭据）、输出格式与完整 Markdown 正文（`ai.markdown`）。
3. **HTML 页面工程与交互关系**：全部 `html-studio-v2` 页面工程（`pages/<id>/project.json`）、本地离线生成的静态 HTML 快照（`pages/<id>/index.html`，无需依赖 HUB 或外部 HTML Editor）、页面目录元数据（`library.json`）、元素级页面跳转连接（`relations.json`）及源码附件（`source/`）。

在任意新环境打开同一份 `.kanban` 文件时，会自动将包内全部 HTML 页面工程与交互关系恢复到运行目录并保持节点 `pageId` 完整关联，离线预览与 HUB HTML Editor 编辑均可直接使用。

## 打包与验证

- 独立桌面应用启动：`npm run start:kanban`
- 独立桌面安装包构建：
  - macOS：`npm run build:kanban:mac`（Apple Silicon：`npm run build:kanban:mac:arm64`，输出 `release/kanban/Kanban-<version>-arm64.dmg` 与 `.zip`）
  - Windows：`npm run build:kanban:win`（输出 `release/kanban/Kanban-Setup-<version>-x64.exe`）
- 独立桌面模式无须安装 HUB 即可直接使用全部思维导图能力；当经由 HUB 启动（`npm start` / `hub call dev.kanban.app.open`）时，节点菜单可直接调起独立 HTML Editor。
- `npm test`：模型、构建计划、菜单与已有功能单元测试。
- `npm run test:kanban:standalone`：独立应用模式真实 Electron 端到端测试（支持设置 `STUDIO_EXECUTABLE` 验证打包后的 `Kanban.app` / `Kanban.exe`）。
- 设置 `HUB_EXECUTABLE` 后执行 `npm run test:kanban`：隔离 HUB、真实 Electron 鼠标操作、父级拖放、框选、平移、关系线、属性、撤销、重载持久化、打开独立 Editor。`npm run test:hub` 保留原有 HUB、HTML 快照、工程包、取消、实时预览回归。

截图与回执位于 `test-results/kanban/`。撤销历史仅保留当前窗口会话，不跨重启。
