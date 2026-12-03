# Kanban (dev.kanban.app)

Kanban 是独立运行在 HUB 四目录架构（`<HUB_HOME>/repos/dev.kanban.app`）下的思维导图与节点画布工具，同时支持直接打包为 Windows / macOS 独立桌面应用。

- **HUB 工具 ID**：`dev.kanban.app`
- **公开能力**：`open`（拉起/置顶窗口）、`library`（节点与交互关系唯一目录写入）、`keepalive`（常驻续租）
- **协作工具**：经 HUB 调度 `dev.kanban.editor`（HTML Editor）打开或生成 HTML 页面快照，自身不加载 GrapesJS。
- **数据与缓存隔离**：运行期严格读写 `HUB_TOOL_DATA_DIR`（`userdata/dev.kanban.app/{dev,release}`）与 `HUB_TOOL_CACHE_DIR`。

## 常用命令

```sh
npm test                  # 单元测试
npm run test:standalone   # 独立桌面模式 Electron E2E 测试
npm start                 # 独立桌面模式启动
npm run build:win         # 构建 Windows 安装包 Kanban-Setup-<ver>-x64.exe
npm run build:mac:arm64   # 构建 macOS Apple Silicon 安装包 Kanban-<ver>-arm64.dmg
```
