# JSON4U

JSON4U 是一个本地优先的数据查看和编辑工具，支持在源码、关系图、表格和列式导航之间切换。桌面版使用 Tauri 2 和 Rust 提供本地文件读写，日常编辑无需登录。

当前版本为 **3.7.10**。已构建和验证的平台是 Apple Silicon Mac，要求 macOS 13 或更高版本。

## 主要功能

- **本地文件与多标签**：打开、编辑、保存和另存文件。各标签分别保留编辑内容、撤销记录和视图状态。磁盘文件被外部修改时，提供继续编辑、另存和重新加载入口。
- **格式与转换**：支持 JSON、JSONL/NDJSON、YAML、TOML、CSV/TSV、Python 和 JavaScript 字面量，以及混合日志中的 JSON。提供格式转换和输出预览。
- **查看与导航**：使用源码、关系图、表格和列式导航查看结构，搜索字段并定位源码。支持复制路径和值、图像导出及调整侧栏宽度。
- **校验与修复**：显示语法错误的位置和原因，提供 JSON 修复预览。应用修复后可检查内容，再决定是否保存。
- **比较与查询**：支持结构比较、文本比较、jq、JSONPath 和本地 yq 查询。查询和转换结果可预览、复制或另存。
- **大文件**：按文件大小、结构和内存压力选择编辑或只读预览。只读模式按 64 KiB 分块查看，支持字节位置跳转和最多八个独立预览。导入和后台分析可取消。
- **草稿与设置**：提供本地草稿恢复、最近文件、主题、折行、缩进和工作区布局设置。
- **AI 助手**：可配置 OpenAI 兼容的 Chat Completions API，用于问答、生成 JSON 和生成 yq 表达式。默认不附加文档，发送范围由用户选择。

## 安装 macOS 版本

从 dist/installers/ 获取 JSON4U_3.7.10_aarch64.dmg，打开后将 **JSON4U.app** 拖入“应用程序”文件夹。同目录的 SHA256SUMS 可用于校验安装包。

```bash
cd dist/installers
shasum -a 256 -c SHA256SUMS
```

当前安装包使用 ad-hoc 签名，用于本地分发。应用菜单中的 **About JSON4U**、左侧操作栏和设置面板均提供版本号入口。

Ubuntu 20.04、22.04、24.04 和 Windows 版本正在适配，目前仓库没有经过验证的对应安装包。

## 使用方法

1. 启动应用，在空白工作区选择“打开”，或使用 ⌘O 选择本地文件。
2. 在源码区编辑内容，在右侧选择图、表或列式导航。拖动分隔线可调整区域宽度。
3. 使用左侧操作栏进行保存、格式化、压缩、修复和比较。使用 ⌘K 打开命令搜索。
4. 使用 ⌘S 保存当前标签，或使用“另存为”选择新路径。修复结果需应用到编辑器后再保存。

AI 助手通过工具栏按钮打开。配置 API 地址、模型 ID 和可选密钥后，点击发送或按 Enter 提交，Shift+Enter 换行。配置和密钥保留在当前应用会话中。

## 本地开发

需要 Node.js、项目指定版本的 pnpm、Rust 和 Xcode Command Line Tools。

```bash
pnpm install --frozen-lockfile
pnpm desktop:dev
```

构建 macOS 应用和 DMG：

```bash
pnpm desktop:build
```

构建结果位于 src-tauri/target/release/bundle/。如本机默认 SDK 与工具链不兼容，可在构建命令前设置 SDKROOT 指向已安装的兼容 SDK。

运行前端测试和类型检查：

```bash
pnpm exec tsc --noEmit
pnpm exec vitest run
```

运行 Rust 测试：

```bash
cargo test --locked --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol
```

## 项目结构

- desktop/ — 桌面工作区、AI 助手、文件操作界面和桌面构建入口
- src/ — 编辑器、解析、关系图、表格和通用前端代码
- src-tauri/ — Rust 文件读写、大文件预览、AI API 和桌面打包配置
- **tests**/ — 前端单元测试
- docs/JSON4U_DESKTOP_PRD.md — 桌面版需求与验收记录

## 许可证

本项目使用 [Apache License 2.0](./LICENSE)。
