# Kanban AI 工作区指南 (dev.kanban.app)

本目录是 **Kanban** 在 HUB 中的唯一受管源码工作区（`D:/HUB/target/local-debug/home/repos/dev.kanban.app`）。

## 架构铁律
1. **职责边界**：本仓库只负责自绘窗口栏的思维导图画布（`electron/kanban-main.cjs`、`renderer/kanban.html`、`renderer/kanban-app.js`）及页面节点目录（`electron/library.cjs`、`electron/mindmap-store.cjs`），不引入 GrapesJS。
2. **HUB 四目录规范**：
   - 运行态数据必须写入 `process.env.HUB_TOOL_DATA_DIR`（对应 `<HUB_HOME>/userdata/dev.kanban.app/{dev,release}`）；
   - 快照交换缓存使用 `<HUB_HOME>/cache/tools/dev.kanban.app/<mode>/exchange`；
   - 严禁硬编码外部磁盘路径或在代码目录内写运行期可变文件。
3. **跨工具通信**：打开或渲染 HTML 页面必须通过 HUB 调用 `dev.kanban.editor.open` / `dev.kanban.editor.render`（位于同级仓库 `../dev.kanban.editor`）。
4. **校验命令**：修改后须通过 `npm test`、`npm run test:standalone` 以及 `hub dev validate .`。
