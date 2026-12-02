# MyEditor 阅读与交互体验升级执行方案（Codex 实施规格）

> 本文档为可直接按阶段执行的工程规格说明。所有开发、测试与验收须严格遵守仓库根目录 `AGENTS.md` 与 `docs/DEVELOPMENT.md` 的工程约定。每个阶段（Phase）完成后应保持工作树可构建、自动化检查通过，并按职责拆分为清晰可审查的提交。

---

## 一、全局目标、架构红线与明确排除项

### 1.1 总体目标

在保持 MyEditor **轻量、克制、逐字节保真、默认零联网** 核心基因的前提下，完成以下四大维度的系统升级：

1. **界面与微交互精细化打磨**：搜索栏限宽与居中留白、箭头按需显隐与调节菜单归位、窄窗口右侧三按钮统一折叠进圆形「更多」按钮、左侧章节刻度缩窄为短横条并在气泡卡片内展示可点击子标题、右侧无轨道闲时隐藏胶囊滚动条、底部状态栏保存状态展示与「打开最近使用」菜单补全。
2. **代码健壮性与安全边界加固**：收敛 `DocumentImageHandler` 本地路径越界与非图片读取风险并修复特殊字符路径、`WKUserContentController` 弱引用解耦、传统鼠标滚轮平滑滚动下沉至 Web 侧避免误伤内部可滚动块。
3. **阅读与编辑核心流补完**：修复相对路径 `.md` 链接与文内 `#标题` 锚点跳转、支持阅读位置前进/后退（`⌘[` / `⌘]`）、从阅读进入编辑时光标精准落点在当前视口/点击段落、放开编辑模式下的全文「源码」直接读写与替换、代码块补齐「一键复制」与按需语法高亮。
4. **阅读器质感跃迁**：图片与 Mermaid 图表点击灯箱缩放漫游（含复制图片）、单张网络图片显示域名/Alt 并支持独立点击加载、GitHub Callouts（`[!NOTE]` 等）语义渲染、只读态安全 HTML 预览（解决 `README.md` 首行等退化为源码框问题）、按需无字体原生 MathML 公式渲染、脚注悬停预览卡片与双向跳转、宽表格横向滚动包装。

### 1.2 不可违背的全局红线（Hard Invariants）

1. **块级无损写回（Byte-level Fidelity）**
   - 打开文档、窗口缩放、切换浅/深色、切换「渲染/源码」、触发搜索/灯箱/折叠/目录导航或单张放行网络图片，**绝不能修改 `session.source`、不得产生 `hasDraft` / `canUndo`，更不得改写磁盘文件字节**。
   - 编辑态下仍仅序列化被改动的顶层块，未改动的块、块间分隔、BOM、CRLF/LF、末尾空行与引用定义（`[id]: url`）逐字节保留原文；撤销后恢复原文字节。
2. **默认零联网隐私边界**
   - 当全局偏好 `loadRemoteImages == false` 且当前文档未整体放行时，任何 Markdown 图片、只读安全预览 HTML 中的 `<img src="https://...">`、`<source>` 或内联样式均**不得发起任何 `http:` / `https:` 网络请求**，除非用户显式点击了该单张占位卡或顶部横幅的「加载图片」。
3. **单编辑器实例与消息幂等隔离**
   - 窗口尺寸变化、主题切换、读写切换、源码/渲染切换均不得重新挂载 React 根或重建 Lexical 实例（`window.MyEditor.inspect().mountCount === 1`）。
   - Web 与原生桥接继续严格校验 `sessionID`、`revision`、`requestID` 与 `sequence`，迟到回调不得污染新状态。
4. **版心视觉对称与排版基线**
   - 无论文档有无章节导轨、无论使用触控板还是外接传统鼠标，渲染态正文在窗口内的左右视觉留白误差必须保持 **`< 1pt`**（`TypographyIntegrationChecks` 中 `abs(leftMargin - rightMargin) < 1`），中文段落保持两端对齐且末行自然收尾，拉丁段落保持 `start` 对齐。
5. **包体积预算与构建合规**
   - 首屏静态资源 `editorInitialBytes` 必须严守 `Configurations/release-size-budget.json` 的 **`≤ 1,450,000` 字节**上限；所有新增语法高亮语言包、MathML 公式引擎等必须采用 Vite 动态 `import()` 按需分块，无对应语法的文档 **0 额外加载**。
   - 当前 `EditorWeb/dist` 总大小距 `editorWebBytes`（`5,700,000` 字节）仅余约 443 KB：优先选用无字体轻量依赖；若最终构建产物（含按需 chunk）略超 `editorWebBytes` 或 `appLogicalBytes`，允许在最终阶段按实测体积最小幅度微调 `Configurations/release-size-budget.json`，并确保 `npm --prefix EditorWeb run build` 自动更新第三方许可证声明且全量测试通过。
   - 代码格式遵循 `.editorconfig`、`.swift-format`（Swift 4 空格）与 Prettier（Web 2 空格）；若更新 `docs/` 下文档，必须使用仓库相对路径链接以通过 `script/check_docs.mjs`。

### 1.3 明确不在本次范围（Non-Goals）

- **不做**跨会话持久化记忆每篇文档上次阅读的滚动位置（重开文档无需恢复历史 `scrollY`）。
- 搜索栏调节下拉菜单**只保留「查找」与「替换」两项**，**不新增**区分大小写、全词匹配、正则表达式开关。
- 顶部工具栏右侧菜单**不并入**「强调色（`ReaderAccent`）」，保持现有的「目录 + 外观（跟随系统/浅色/深色）+ 编辑」三项能力。
- 左侧章节导轨（`ChapterRail`）**只绘制单级统一短横条**，不做多级长短刻度区分，也不在导轨旁绘制搜索命中圆点。

---

## 二、分阶段实施计划（Phased Execution Plan）

---

### Phase 1：界面交互与视觉专项打磨

#### 1.1 顶部工具栏：搜索框限宽居中留白 + 最窄宽度三按钮统一收进圆形「更多」按钮

- **涉及文件**
  - `Sources/MyEditor/Windows/NativeWindows.swift`
  - `Sources/MyEditor/Views/ReaderToolbar.swift`
  - `Sources/MyEditor/Views/DocumentSearchView.swift`
  - `Sources/MyEditor/Diagnostics/Validation/InteractionIntegrationChecks.swift`
- **实施规格**
  1. **搜索框最大宽度与左右对齐留空**：
     - 搜索框设最小宽度 `190pt`、最大宽度 `320pt`（可根据视觉微调在 `300~340pt` 固定常量）。
     - 当窗口宽度充裕时，搜索框伸展至最大宽度封顶，搜索框右侧与右边功能区（「目录 + 外观 + 编辑」）之间留出弹性空白（左右两端对齐，中间留空）。
     - **AppKit 布局防坑提示（关键）**：切勿简单将工具栏改为 `[searchItem, .flexibleSpace, ...]` 同时保留 `host.setContentHuggingPriority(.init(1), for: .horizontal)`——在 AppKit `NSToolbar` 中，`.flexibleSpace` 会抢占水平伸展优先级并把搜索框死死压在 `190pt` 最小宽度（参见仓库历史提交 `5c17cf9`）。应在 `ReaderWindowController`（监听窗口宽度变化）中显式计算并更新搜索宿主视图的宽度约束 `min(maxSearchWidth, max(190, availableToolbarWidth))`，或设置高于弹性空白的尺寸优先级，确保宽窗口下搜索框稳定达到最大宽度且右侧留空。
  2. **窄窗口右侧三功能统一折叠进圆形「更多」按钮**：
     - 右侧功能范围固定为现有的三项：**「目录」**、**「外观（跟随系统 / 浅色 / 深色）」**、**「编辑 / 完成」**。
     - 常规及宽窗口（例如窗口宽度 `≥ 600pt`）保持展示独立的目录图标按钮、外观图标菜单与「编辑/完成」按钮。
     - 当窗口缩窄至紧凑阈值以下（例如 `< 600pt`，含最小窗口宽度 `480pt`）时，**不依赖 `NSToolbar` 默认从右向左逐个参差溢出**，而是将右侧区域切换为**单个圆形「更多」按钮**（例如直径 `28pt` 的正圆胶囊/材质底容器，内含 `Image(systemName: "ellipsis")`，点击弹出原生菜单，菜单内含：「目录」子菜单、分隔线、「外观」选项组或子菜单、分隔线、「编辑/完成」动作项）。
     - 确保在 `480pt` 最窄窗口下：`红黄绿窗口按钮 + 搜索框（≥190pt，完整显示“搜索”占位符） + 圆形更多按钮` 完整可见，不触发二次系统 `»` 溢出截断。
  3. **同步更新集成验收测试**：
     - 修改 `InteractionIntegrationChecks.swift` 第 84–110 行旧断言：
       - 在 `480pt` 下断言搜索框与圆形「更多」按钮均在可见工具栏内，搜索占位符不截断，且通过该「更多」菜单可正常触发目录跳转、外观切换与进入编辑；
       - 在 `960pt` 下断言搜索框宽度达到设定的最大宽度上限（如 `320pt ± 2pt`），且与右侧控件群之间存在预期的中间留白（移除旧的 `next - search.maxX <= 32` 撑满断言）；
       - 同步核对 `EditorIntegrationChecks.swift` 第 138–168 行对工具栏菜单动作的调用，确保兼容新的紧凑菜单结构。

#### 1.2 搜索栏细节：上下箭头按需显隐、调节图标替换、默认选中「查找」

- **涉及文件**
  - `Sources/MyEditor/Views/DocumentSearchView.swift`
  - `Sources/MyEditor/App/DocumentSearchState.swift`
- **实施规格**
  1. **上下切换箭头按需显示**：
     - `chevron.up`（上一处）与 `chevron.down`（下一处）两个按钮**仅在 `!state.query.isEmpty && state.count >= 2` 时渲染显示**。
     - 当 `state.query.isEmpty`、`state.count == 0` 或 `state.count == 1` 时隐藏上下箭头；但只要 `!state.query.isEmpty`，计数文本（如 `0/0`、`1/1`、`2/5`）仍正常显示。
  2. **替换下拉图标为调节图标**：
     - 将查找/替换菜单触发按钮的图标由 `text.magnifyingglass` 改为 `slider.horizontal.3`（保持清晰的点击热区与无障碍标签）。
  3. **下拉菜单内容与默认「查找」归位**：
     - 下拉菜单内**严格只保留「查找」和「替换」两个选项**。
     - 修复关闭替换面板后勾选状态残留问题：监听 `state.showsReplacement` 变化（如 `.onChange(of: state.showsReplacement)`），一旦 `showsReplacement` 变为 `false`（无论是点击替换弹窗右上角 `xmark` 按钮，还是点击窗口其他位置使 `.popover` 自动收起），立即将 `state.mode` 重置为 `.find`。这样只要替换弹窗未打开，用户点开调节图标菜单时默认勾选的一定是「查找」。

#### 1.3 左侧章节锚点刻度（`ChapterRail`）：单级短横条 + 气泡卡片内可点击子标题 + 源码滚动联动

- **涉及文件**
  - `Sources/MyEditor/Views/ChapterRail.swift`
  - `Sources/ManuscriptCore/DocumentSession.swift`
  - `EditorWeb/src/editor/scrolling.js`
  - `EditorWeb/src/editor/SourceEditor.jsx`
- **实施规格**
  1. **单级短横条刻度样式**：
     - 导轨仅绘制 `session.primaryHeadings` 单级统一刻度，不绘制多级刻度。
     - 缩窄常态横条长度：默认宽度由 `20pt` 缩窄为 **`10pt`**（常态高 `2pt`，当前激活章节高 `2.5~3pt` 并着强调色），鼠标悬停（hover）时平滑变长至 **`24pt`**（保留每行充足的透明点击/悬停热区，不降低瞄准容错率）。
  2. **悬停气泡卡片展示可点击子标题列表**：
     - 对当前悬停的主章节 `heading`，从 `session.outline` 中提取位于该主章节之后、下一同级（或更高层级）主章节之前的全部子标题（例如 `H2` 下的 `H3`/`H4`）。
     - 若该章包含子标题，在 `ChapterPreviewCard` 的主标题与「约 N 字」下方展示分隔线及紧凑的子标题列表（按相对层级做轻量缩进，子标题过多时卡片内列表限高可滚动，当前激活的 `activeHeadingID` 高亮显示）。
     - 点击任意子标题按钮时，调用 `application.navigate(session, to: subheading.id)` 跳转并关闭气泡卡片；点击主标题区域同样支持跳转至该主章节。
     - **防断触交互桥接（关键）**：移除 `ChapterPreviewCard` 上原有的 `.allowsHitTesting(false)`（`ChapterRail.swift` 第 107 行），为卡片视图本身同样绑定 `.onHover`。当指针离开左侧刻度移向右侧气泡卡片时，利用 `120~150ms` 的收起缓冲任务判断指针是否已进入卡片内部；只要指针在刻度或卡片任一区域内即保持卡片展开，彻底避免鼠标移过去点子标题时卡片提前消失。
  3. **全文「源码」模式下的章节高亮联动**：
     - 修复 `EditorWeb/src/editor/scrolling.js` 第 73 行在 `runtime.showsSource || runtime.fallback` 时直接提前返回导致导轨高亮冻结的问题：在源码/回退模式下根据滚动视口顶部对应的文档字符偏移 `offset` 匹配 `runtime.outline`，同样调用 `post('activeHeading', { id })` 实时同步当前章节。

#### 1.4 右侧滚动栏：闲时隐藏、无轨道单根胶囊滚动条

- **涉及文件**
  - `EditorWeb/src/styles/styles.css`
  - `EditorWeb/src/editor/scrolling.js`
  - `Sources/MyEditor/Views/ChapterRail.swift`（确保导轨自身保持隐藏滚动条）
- **实施规格**
  1. **视觉形态**：
     - 页面右侧（含渲染视图与全文源码视图）不显示滚动槽轨道背景、边框或上下箭头，仅保留**单根圆角胶囊滚动条滑块**（宽约 `6px`，`border-radius: 999px`，浅色模式下使用克制的半透明深灰如 `rgba(0, 0, 0, 0.28)`，深色模式下使用半透明浅灰如 `rgba(255, 255, 255, 0.30)`，悬停/拖拽时略加深）。
  2. **闲时隐藏与唤醒机制**：
     - 页面滚动中、正在拖拽滚动条、或鼠标指针靠近窗口右侧边缘（如距右边缘 `16px` 内且页面内容超出视口高度可滚动）时显示胶囊滚动条；
     - 停止滚动且指针离开右缘约 `800ms` 后平滑淡出隐藏（不论系统连接的是触控板还是外接传统鼠标，表现完全一致）。
     - 注意：在 WebKit 中一旦声明 `::-webkit-scrollbar` 伪元素会接管原生滚动条渲染，可通过顶层自绘固定定位胶囊指示器（支持拖拽与轨道点击定位 + 原生隐藏滚动条 `scrollbar-width: none` / `::-webkit-scrollbar { display: none }`）或受控透明轨道方案实现。**强烈推荐轻量自绘 overlay 胶囊滑块 + 隐藏原生滚动条**：既能 100% 实现平滑 opacity 淡入淡出过渡，又能彻底摆脱外接鼠标下非浮层滚动槽挤压版心的问题！
  3. **严格版心对称与截图基线兼容**：
     - 校验 `TypographyIntegrationChecks.swift` 第 164–167 行与第 269–271 行：所有测试窗口宽度下正文 `abs(leftMargin - rightMargin) < 1` 必须严格成立。
     - 校验 `SearchIntegrationChecks.swift` 第 119–169 行：搜索前后截图对比（`cleared == baseline`）期间不得因滚动条残影闪烁造成像素差异（闲置状态下胶囊完全隐藏 `opacity: 0`）。

#### 1.5 底部状态栏升级与「打开最近使用」菜单补全

- **涉及文件**
  - `Sources/MyEditor/Views/ReaderView.swift`
  - `Sources/MyEditor/App/RecentDocuments.swift`
  - `Sources/MyEditor/App/ReaderCommands.swift`
- **实施规格**
  1. **底部状态栏信息接入**：
     - 底部状态栏保留保存、冲突及原文模式提示。本轮取消字数和预计阅读时长。
     - 窄窗口（`480pt`）下设置压缩优先级（`layoutPriority`），确保右侧「源码/渲染」分段控件与字号百分比菜单永不被挤压变形。
  2. **「文件 → 打开最近使用」菜单**：
     - 将 `RecentDocuments` 最大记录数由 `5` 提升至 `10`，新增 `clear()` 清空方法。
     - 在 `ReaderCommands.swift` 的 `.newItem` 命令组（「打开文档…」下方）加入 `Menu("打开最近使用")`，列出最近文档（同名文件附带父目录区分），底部附分隔线与「清空菜单」按钮（列表为空时禁用）。

- **Phase 1 验收标准**
  - 运行 `./script/check.sh` 全部通过；
  - 运行 `./script/build_and_run.sh --feature-checks=interaction,search,typography` 与 `--editor-checks` 全部通过。

---

### Phase 2：代码健壮性、安全边界与滚轮事件重构

#### 2.1 `DocumentImageHandler` 本地路径越界收敛与特殊字符解析修复

- **涉及文件**
  - `Sources/MyEditor/Editor/MarkdownWebEditor.swift`
  - `EditorWeb/src/markdown/markdown.js`
  - `Tests/CoreChecks/` 或 `EditorWeb/test/markdown.test.js` + `InteractionIntegrationChecks.swift`
- **实施规格**
  1. **修复特殊字符相对路径解析**：
     - 当前 `DocumentImageHandler` 使用 `URL(string: reference, relativeTo: directory)`，当 `reference`（经 query 解码后）包含空格、中文、方括号或附带 `?query` / `#hash` 时易解析失败或报错。
     - 先剥离 `reference` 中的 `#fragment` 与 `?query`，拒绝非相对路径/非法的 scheme，使用安全的相对文件路径解析（如基于 `directory` 解析并标准化 `standardizedFileURL.resolvingSymlinksInPath()`），正确支持 `./assets/架构图 01.png` 等常见路径。
  2. **收敛文件系统越界与非图像文件读取风险**：
     - 拒绝 `file://` 绝对系统路径直读；仅允许解析后的真实文件路径位于**当前文档所在目录及其子目录**内（若文档尚未保存 `session.url == nil`，不读取本地相对文件）。
     - **文件类型双重校验**：目标路径扩展名或 `UTType(filenameExtension:)` 必须归属图像类型（`conforms(to: .image)`，涵盖 png、jpg/jpeg、gif、webp、svg、avif、heic、bmp、tiff、ico），并在读取后对非 SVG 二进制数据做基础图像头部校验或拒绝纯文本敏感文件，彻底阻断恶意 Markdown 通过含多个 `../` 路径段的图片引用读取非图片敏感文件。

#### 2.2 `WKUserContentController` 弱引用消息代理

- **涉及文件**
  - `Sources/MyEditor/Editor/MarkdownWebEditor.swift`
- **实施规格**
  - 新增私有轻量包装类 `WeakScriptMessageHandler: NSObject, WKScriptMessageHandler`，内部持有 `weak var handler: (any WKScriptMessageHandler)?` 并转发 `userContentController(_:didReceive:)`。
  - 在 `makeNSView` 中通过 `WeakScriptMessageHandler(context.coordinator)` 注册 `"myEditor"` 消息处理器，`dismantleNSView` 仍保留移除清理。确保即使 AppKit 延迟销毁 `WKWebView`，也不会通过 `WKUserContentController` 强引用滞留 `Coordinator` 与 `DocumentSession`。

#### 2.3 传统鼠标滚轮平滑滚动下沉至 Web 侧（不误伤内部滚动容器）

- **涉及文件**
  - `Sources/MyEditor/Editor/MarkdownWebEditor.swift`
  - `EditorWeb/src/editor/scrolling.js`
- **实施规格**
  1. 移除 `MarkdownWebEditor.Coordinator` 中的 `NSEvent.addLocalMonitorForEvents(matching: .scrollWheel)`、`wheelMonitor`、`activeWheelMonitors` 与 `filterWheel`（消除每次滚轮 tick 跨进程 IPC 调用与全局误拦截）。
  2. 在 `EditorWeb/src/editor/scrolling.js` 中直接注册 `{ passive: false }` 的 `wheel` 事件监听：
     - 仅当 `runtime.readOnly && !runtime.showsSource && !runtime.fallback`、无修饰键（`ctrlKey/metaKey/altKey/shiftKey` 均为 `false`）、纯垂直滚动（`deltaX === 0 && deltaY !== 0`）、未开启系统减弱动态效果（`!matchMedia('(prefers-reduced-motion: reduce)').matches`），且属于离散鼠标滚轮特征（如 `event.deltaMode === WheelEvent.DOM_DELTA_LINE` 或非触控板连续高精度整数步进）时，才拦截 `event.preventDefault()` 并调用 `addWheelDelta` 平滑滚动；
     - **内部滚动容器放行检查（关键）**：从 `event.target` 向上遍历至 `document.body` 之前，若命中任何可滚动元素（如代码块 `.cm-scroller`、宽表格容器、Mermaid 横向/纵向滚动容器、灯箱浮层等，满足 `scrollHeight > clientHeight` 且未滚至对应方向尽头），直接放行浏览器原生滚动，绝不吞掉事件。

- **Phase 2 验收标准**
  - 新增针对含空格/中文图片路径成功加载、越界路径 `../../` 及非图片文件被拒绝的自动化测试；
  - 运行 `./script/check.sh` 与 `--feature-checks` 全部通过，关闭文档后 `RuntimeDiagnostics` 中 `released == true` 保持成立。

---

### Phase 3：阅读与编辑核心体验补完

#### 3.1 文内 `#标题` 锚点跳转、相对路径 `.md` 链接打开、阅读历史前进/后退（`⌘[` / `⌘]`）

- **涉及文件**
  - `Sources/MyEditor/Editor/MarkdownWebEditor.swift`
  - `Sources/MyEditor/App/ApplicationController.swift`
  - `Sources/MyEditor/App/ReaderCommands.swift`
  - `EditorWeb/src/editor/scrolling.js`
  - `EditorWeb/src/markdown/markdown.js`
  - `EditorWeb/src/main.jsx`
  - `EditorWeb/test/navigation.test.js`
- **实施规格**
  1. **文内锚点跳转（`#slug`）**：
     - 为大纲标题补充遵循 GitHub GFM 惯例的 `slug` 生成函数（转小写、保留中英文字符数字与连字符、空白转 `-`、移除标点、同名标题依次追加 `-1`、`-2`）。
     - 在阅读态拦截点击页面内 `#...` 链接（含 URL 解码后的锚点名），匹配标题 `slug`、`id` 或脚注锚点并平滑定位滚动，不触发 WebKit 页面跳转。
  2. **相对路径 `.md` 文档链接打开**：
     - 当用户在阅读态点击链接时，若链接为相对路径（WebKit 解析为 `myeditor-app://editor/...` 且非编辑器自身入口）或本地 `file:` Markdown 链接：
       - 提取相对路径部分与可选的 `#fragment`；
       - 若当前 `session.url` 存在，基于 `session.url.deletingLastPathComponent()` 解析目标文件 `URL`（标准化路径）；
       - 若 `ManuscriptCodec.isMarkdownFile(targetURL)` 为真，调用 `application.open([targetURL])` 打开（若已打开则激活对应标签页），并在目标会话 `editorReady` 后（若带有 `#fragment`）自动跳转至对应标题锚点；
       - `http` / `https` / `mailto` 链接继续交由 `NSWorkspace.shared.open` 打开；其余未知协议一律 `.cancel` 拦截。
  3. **阅读位置前进/后退栈（`⌘[` / `⌘]`）**：
     - 为每个文档会话维护轻量的阅读跳转栈（记录通过目录点击、文内 `#anchor` 点击、脚注正反跳触发跳转前的 `scrollY` 位置与跳达后的位置，栈深上限如 `30`）。
     - 在 `ReaderCommands.swift` 的「阅读」菜单中新增 **「返回上一位置」（快捷键 `⌘[`）** 与 **「前进下一位置」（快捷键 `⌘]`）**，根据当前会话的 `canNavigateBack` / `canNavigateForward` 动态启停。

#### 3.2 从阅读切入编辑时的原位光标落点

- **涉及文件**
  - `EditorWeb/src/main.jsx`
  - `EditorWeb/src/editor/scrolling.js`
- **实施规格**
  - 在阅读态监听正文的 `pointerdown` / 点击事件，记录最近一次点击落在哪个顶层块及大致字符偏移（切换其他文档时清空）。
  - 当 `configure(options)` 检测到从只读切入编辑（`!options.readOnly && wasReadOnly && !options.preserveFocus`）时：
    - 优先将 Lexical 光标定位到最近点击的正文块（若无点击记录，则定位到当前视口顶部第一个可见正文块，避免默认落回全文第 1 行）；
    - 全程保持当前视口 `scrollY` 稳定不跳动（配合 `captureReadingPosition`）。

#### 3.3 编辑模式下放开全文「源码」读写与查找替换

- **涉及文件**
  - `EditorWeb/src/main.jsx`
  - `EditorWeb/src/search/search.js`
  - `Sources/MyEditor/Views/DocumentSearchView.swift`
  - `Sources/MyEditor/App/DocumentSearchCoordinator.swift`
- **实施规格**
  1. 在 `EditorWeb/src/main.jsx` 中，全文源码视图 `<SourceEditor nodeKey="source-preview" ... />` 的 `readOnly` 属性由硬编码 `true` 改为传入当前的 `readOnly` 状态（即阅读态只读，点击「编辑」后可写）。
  2. 当用户在 `!readOnly && showsSource` 下编辑源码时：
     - 实时更新 `runtime.source`、递增 `runtime.sequence`、驱动防抖同步/保存、更新大纲与撤销/重做可用状态（复用 CodeMirror 历史或统一桥接 `undo`/`redo`）；
     - 标记 `sourceEditedWhileInSourceView = true`。
  3. 当用户从「源码」切回「渲染」（`!options.showsSource && runtime.showsSource`）：
     - **关键性能与测试守恒**：若期间**未在源码视图修改过内容**（`!sourceEditedWhileInSourceView`），直接切换显示隐藏，**不重新执行 `importDocument`**（确保 `SearchIntegrationChecks.swift` 第 98–101 行零改动切换 `sequence == 0 && mountCount == 1` 继续通过）；
     - 若期间**在源码视图做过修改**，调用 `importDocument(runtime.source, ...)` + `beginTracking` 将最新 Markdown 同步回同一个 Lexical 实例（不重建 React 根，`mountCount` 仍为 `1`），随后重置标记。
  4. 全文源码中主动删除的末尾换行按用户输入保存。用混合 LF/CRLF 文档验证未编辑行逐字节保留，并验证交替在渲染和源码视图编辑后可以连续撤销、重做。
  5. 同步解锁 `isEditing && showsSource` 下的搜索替换：移除 `DocumentSearchView.swift` 第 103 行、`DocumentSearchCoordinator.swift` 第 91 行与 `EditorWeb/src/search/search.js` 第 323 行对 `showsSource` 的一刀切禁用（仅当 `readOnly` 只读且不允许进入编辑时限制，或在 `!session.isClosing` 下执行源码区间替换并自动进入编辑态，与渲染态替换体验对齐）。

#### 3.4 代码块「一键复制」、按需语法高亮与可扩展语言输入

- **涉及文件**
  - `EditorWeb/src/diagram/DiagramBlock.jsx`
  - `EditorWeb/src/editor/SourceEditor.jsx`
  - `EditorWeb/src/styles/styles.css`
  - `EditorWeb/package.json`
- **实施规格**
  1. **一键复制按钮**：
     - 在 `CodeBlock`（含普通代码块与展开源码的 Mermaid 块）顶部 `.source-toolbar` 右侧增加「复制」按钮。
     - 点击通过 `navigator.clipboard.writeText(code)`（附 `textarea` 回退）复制纯文本代码，成功后按钮文案/图标短暂变为「已复制」持续 `1.5s`；复制动作不触发编辑器聚焦或脏标记。
  2. **代码块按需语法高亮**：
     - 为非 `fullDocument` 的 `SourceEditor` 增加 `language` 属性支持。
     - 基于现有的 `@codemirror/language` + `@lezer/highlight` 体系，按 `language` 别名（如 `js/javascript/jsx`、`ts/typescript/tsx`、`json`、`html/xml`、`css`、`md/markdown`、`py/python`、`swift`、`sh/bash/zsh/shell`、`rust/rs`、`go`、`yaml/yml`、`sql`、`c/cpp`）通过**动态 `import()`** 懒加载对应的轻量语法包（或紧凑的流式词法高亮器），通过 `Compartment` 注入 `SourceEditor`。
     - 首屏主包绝不静态打包各语言语法；浅色/深色主题共享清晰柔和的高亮配色变量。
  3. **编辑态语言输入优化**：
     - 将 `DiagramBlock.jsx` 中原先仅固定 10 种语言的 `<select>` 升级为带 `<datalist>` 常用语言提示的紧凑 `<input>`（或支持自定义输入的轻量选择器），允许输入任意合法语言标识（如 `rust`、`toml`、`graphql`）并原样写回代码围栏。

- **Phase 3 验收标准**
  - 新增 `navigation.test.js` / `EditorIntegrationChecks` 覆盖：相对 `.md` 链接打开、`#标题` 锚点跳转、`⌘[`/`⌘]` 前进后退、编辑态源码修改写回与替换、代码块复制与高亮；
  - `./script/check.sh` 与全量 `--feature-checks` 通过。

---

### Phase 4：富媒体阅读增强（灯箱漫游 + 单张网络图片按需加载）

#### 4.1 图片与 Mermaid 图表灯箱视图（Lightbox Overlay）

- **涉及文件**
  - 新增 `EditorWeb/src/diagram/MediaLightbox.jsx`（或 `EditorWeb/src/editor/MediaLightbox.jsx`）
  - `EditorWeb/src/main.jsx`
  - `EditorWeb/src/diagram/DiagramBlock.jsx`
  - `EditorWeb/src/styles/styles.css`
- **实施规格**
  1. **触发边界**：
     - **仅在只读阅读态（`readOnly === true`）下生效**：点击正文中已加载的普通图片（排除未加载的网络图片占位卡）或点击已成功渲染的 Mermaid 图形区域（也在 Mermaid 工具栏提供「放大查看」按钮），打开全视口灯箱浮层。
     - 编辑态下点击图片仍保持 MDXEditor 原有的节点选中行为，不弹出灯箱。
  2. **交互能力**：
     - 支持滚轮/触控板双指缩放（`0.5x ~ 5x`）、指针拖拽平移（Pan）、双击或工具栏按钮一键「适应窗口 / 1:1 原始比例」复位；
     - 顶部/底部半透明悬浮工具栏提供 **「复制图片」**（将 Mermaid SVG 或正文图片经高分 `<canvas>` 导出 PNG 写入 `ClipboardItem`，Mermaid 额外支持「复制 SVG 源码」）与 **「关闭」** 按钮；
     - 按 `Esc` 键或点击暗色背景遮罩关闭灯箱（注意：若当前搜索框未聚焦，Web 侧 `Esc` 优先关闭灯箱，不影响原生搜索 Esc 清空逻辑）。
     - 灯箱挂载在编辑器内容树之外（Portal 至 `document.body` 或 `<main>` 同级），**打开与关闭绝不改动 `.document-content` DOM，也不污染撤销栈或草稿状态**。

#### 4.2 单张网络图片信息占位卡与独立点击加载

- **涉及文件**
  - `EditorWeb/src/main.jsx`
  - `EditorWeb/src/styles/styles.css`
  - `Sources/MyEditor/Diagnostics/Validation/InteractionIntegrationChecks.swift`
- **实施规格**
  1. **占位卡信息升级**：
     - 当 `remoteImages == false` 且某外链 `http/https` 图片 URL 未被当前会话单独放行时，生成动态 SVG `data:image/svg+xml;charset=utf-8,...` 占位图（保持 `<img src="data:image/svg+xml;charset=utf-8,%3Csvg...">` 前缀结构，完美兼容 MDXEditor 图片插件与现有 `InteractionIntegrationChecks.swift` 第 161 行断言！）：
       - 从当前文档已解析的图文映射或对应 `<img>` 的 `alt` 属性与 URL `hostname` 提取信息，在占位 SVG 中清晰排版展示：**图标 + 图片说明（`alt` 文本，超长省略；无 `alt` 显示“网络图片”） + 来源域名（如 `example.com`） + 「点击加载此图」提示文案**（适配浅色/深色可读对比度）。
       - 为该被阻止的 `<img>` 标记 `data-blocked-remote-src="<原始URL>"`（只读态下鼠标样式设为 `pointer`）。
  2. **单张点击原位加载**：
     - 在正文区域拦截对带有 `data-blocked-remote-src` 图片的点击：将该 URL 加入当前会话的 `allowedRemoteImageURLs` 集合（切换新文档 `load()` 时清空），触发图片预览更新使该张图片原位加载真实 URL；
     - 同步从 `blockedImages` 集合移除该 URL 并向原生发送更新后的 `post('remoteImages', { blocked: blockedImages.size })`——当用户把文中的单张图片都点开后，原生顶部的「已阻止 N 张网络图片」横幅会自动消失！
     - 全程不改动 `runtime.source`，不产生未保存状态；原生顶部横幅的「加载图片」（一键放行整篇文档）与「始终加载」继续正常工作。

- **Phase 4 验收标准**
  - 新增并运行自动化检查验证：单张网络图片占位图包含域名信息、点击单张仅加载该图且 `blockedRemoteImages` 计数递减、不修改 Markdown 原文；点击已加载图片或 Mermaid 打开灯箱并可按 `Esc` 干净关闭；
  - `./script/check.sh` 与 `InteractionIntegrationChecks` 通过。

---

### Phase 5：语法阅读质感跃迁（宽表格、Callouts、安全 HTML、MathML 公式、脚注预览）

#### 5.1 宽表格局部横向滚动

- **涉及文件**
  - `EditorWeb/src/styles/styles.css`
  - `EditorWeb/src/main.jsx`（必要时的轻量表格容器样式适配）
- **实施规格**
  - 解决多列宽表格在 `40ic` 正文栏内被过度挤压或被 `html { overflow-x: hidden }` 截断的问题：在阅读态下让宽表格具备平滑水平滚动能力（例如表格滚动容器 `max-width: 100%; overflow-x: auto`，单元格保持合理最小可读宽度），同时确保普通窄表格（如 `TypographyIntegrationChecks.swift` 第 33–35 行的双列表格与 `SearchIntegrationChecks` 表格）布局、边框和单元格文本测量完全不受影响。

#### 5.2 GitHub Alerts / Callouts 阅读态语义渲染

- **涉及文件**
  - 新增 `EditorWeb/src/markdown/readingEnhancements.js`（或内聚于 `EditorWeb/src/markdown/`）
  - `EditorWeb/src/main.jsx`
  - `EditorWeb/src/styles/styles.css`
- **实施规格**
  - 支持标准 5 类 GitHub Callouts：`> [!NOTE]`、`> [!TIP]`、`> [!IMPORTANT]`、`> [!WARNING]`、`> [!CAUTION]`（首行标记不区分大小写）。
  - **无损实现策略**：不篡改 Lexical 底层的 Markdown AST 序列化结构（保证块级保真 `documentSync.js` 零退化）。在 `readOnly === true` 时对匹配的 `blockquote` 元素标注 `data-callout="note|tip|important|warning|caution"` 及语义化标题样式（隐藏原始 `[!NOTE]` 括号字面量或以精致徽标呈现，仅在视觉层修饰，注意不得破坏 `search.js` 基于文本节点的 `TreeWalker` 偏移映射——若需隐藏 `[!NOTE]` 前缀，可通过结构化 `RawMarkdownNode` 只读分支渲染或保持文本节点长度一致的视觉修饰；推荐对纯阅读修饰仔细验证全文搜索匹配高亮偏移完全准确！）；切回编辑态时移除修饰，直接原位编辑原始 `> [!NOTE]` 文本。

#### 5.3 只读态安全 HTML 预览（告别 README 首行源码框）

- **涉及文件**
  - `EditorWeb/src/markdown/rawMarkdown.jsx`
  - `EditorWeb/src/markdown/htmlSanitizer.js`（新增，纯内置 `DOMParser` 实现，零第三方体积开销）
  - `EditorWeb/src/styles/styles.css`
- **实施规格**
  1. **严格白名单净化器（`htmlSanitizer.js`）**：
     - 使用浏览器内置 `DOMParser().parseFromString(html, 'text/html')` 解析，**绝不执行任何脚本**。
     - **允许的安全标签白名单**：`h1, h2, h3, h4, h5, h6, p, div, span, img, picture, source, a, details, summary, kbd, sup, sub, br, hr, strong, b, em, i, u, s, del, ins, code, pre, mark, small, abbr, blockquote, ul, ol, li, dl, dt, dd, table, thead, tbody, tfoot, tr, th, td, figure, figcaption`。
     - **允许的安全属性白名单**：`href, src, alt, title, width, height, align, open, colspan, rowspan, start, reversed, dir, lang`（将旧式 HTML `align="center|right|left"` 映射为安全内联对齐或 `data-align` CSS 规则；严禁一切 `on*` 事件属性、`style` 内联外部 URL、`srcdoc`、`formaction`）。
     - **URI 协议过滤**：`href` 仅允许 `#...`、相对路径、`http:`、`https:`、`mailto:`；`src` 仅允许 `data:image/...`、本地相对路径（重写为 `myeditor-resource://...` 走 `DocumentImageHandler`）以及受控的 `http:` / `https:`（当未放行网络图片时，必须同样替换为 4.2 的网络图片占位 SVG 并记入 `blockedImages`，严禁通过 HTML `<img>` 绕过零联网限制！）。
  2. **降级与切换逻辑**：
     - 若 HTML 块包含危险/可执行标签（如 `<script>`、`<iframe>`、`<object>`、`<embed>`、`<style>`、`<svg onload>` 等）导致清洗后无可见安全内容（例如 `EditorIntegrationChecks.swift` 第 207 行的 `<script>window.__documentScriptExecuted = true</script>`），则**保持原有的只读 `SourceEditor` 源码框展示**，让作者看清其中包含原始脚本标签且永不执行。
     - 对于安全可预览的 HTML 块（如 `README.md` 首行 `<h1><img ...> MyEditor</h1>`、`<details><summary>...`、`<kbd>⌘F</kbd>`），在 `readOnly === true` 时渲染净化后的预览视图，悬停右上角提供轻量的「查看源码」切换小按钮；一旦进入编辑模式（`readOnly === false`）或全文搜索命中该 HTML 源码内部标签文本需高亮定位时，无缝展开/切回 `SourceEditor`，确保 `FidelityIntegrationChecks` 与 `SearchIntegrationChecks`（第 28 行 `<div>小猫</div>` 搜索高亮与清空像素对比）100% 兼容！

#### 5.4 按需无字体原生 MathML 公式渲染（`$...$` 与 `$$...$$`）

- **涉及文件**
  - `EditorWeb/src/markdown/rawMarkdown.jsx`
  - `EditorWeb/src/markdown/markdown.js`
  - `EditorWeb/package.json`
  - `EditorWeb/src/styles/styles.css`
- **实施规格**
  1. 复用 Mermaid 已使用的 KaTeX，以 `output: "mathml"` 生成标准 `<math>`。使用 WebKit 原生 MathML 排版，不引入公式字体文件。
  2. **按需动态分块**：仅在 `RawBlock` 检测到公式语法（行内 `$...$` 或块级 `$$...$$`）且处于 `readOnly === true` 时，才执行 `import('katex')` 动态加载并渲染 `<math>`（含块级公式独立段或图文混排段落中的公式）；普通无公式文档绝不下载或解析该模块。
  3. 语法容错与保真：若某段包含非标准 `$` 或转换失败，静默回退原文字面量显示；切入编辑态（`readOnly === false`）时恢复为 `SourceEditor` 原文编辑，保证原文字节与撤销历史无损。
  4. 测试兼容：核对 `FidelityIntegrationChecks.swift` 第 149–180 行（`正文有 **粗体**、脚注[^1] 和公式 $E=mc^2$。`），确保其 Lexical 装饰器节点挂载、编辑保存与字节保真断言全部通过。

#### 5.5 脚注（`[^id]`）上标角标、悬停预览卡片与双向跳转

- **涉及文件**
  - `EditorWeb/src/markdown/markdown.js`
  - `EditorWeb/src/markdown/rawMarkdown.jsx`
  - `EditorWeb/src/styles/styles.css`
- **实施规格**
  1. 在文档导入/解析阶段收集文内的脚注定义映射（`identifier -> { text, offset }`，支持 GFM `footnoteDefinition`）。
  2. 在 `readOnly === true` 时，行内 `[^id]` 不再渲染为生硬的 `SourceEditor` 小方框，而是渲染为精致的上标链接角标（如 `[1]`）：
     - **悬停预览（Hover / Focus Popover）**：鼠标移入角标（约 `120ms` 防抖）或键盘聚焦时，在角标旁弹出轻量浮层卡片直接显示对应的脚注内容（过长时限高可滚动，不超出视口左右边界）；
     - **双向点击跳转**：点击角标将当前位置推入阅读历史栈并滚动定位至文末脚注定义处；文末脚注定义在阅读态下同样优美呈现并提供 `↩` 返回原引用位置按钮。
  3. 切入 `readOnly === false`（编辑态）时仍还原为原始 `[^id]` 行内源码供无损编辑，未改动时 100% 保持原文。

---

## 三、终验门禁与包体积预算校准（Final Acceptance Gate）

全部阶段完成后，Codex 必须顺序执行并通过以下完整检查矩阵，不得跳过任何一项：

1. **代码格式化与静态检查**
   ```sh
   ./script/format.sh --write
   ./script/check.sh
   ```
   - 确认 Swift 编译零错误、`CoreChecks` 全绿、`EditorWeb/test/*.test.js` 与 `Tests/BuildScripts/*.test.mjs` 全绿、Vite 生产构建成功且 `dist/THIRD-PARTY-NOTICES.txt` 已自动收录新增运行时依赖许可证、`check_docs.mjs` 通过。

2. **真实 AppKit + WKWebView 集成验证矩阵**
   ```sh
   ./script/build_and_run.sh --editor-checks
   ./script/build_and_run.sh --feature-checks
   ./script/build_and_run.sh --drop-checks
   ```
   - 逐一核对 `.cache/last-validation-directory` 下输出的 JSON 报告，确认 `passed == true`。

3. **包体积预算实测与校准**
   - 运行大小测量验证 `EditorWeb/dist` 的 `editorInitialBytes` 与 `editorWebBytes`：
     - **硬指标**：`editorInitialBytes` 必须保持 `≤ 1,450,000` 字节（确认 Mermaid、代码高亮语言包、MathML 引擎均处于按需异步 chunk，未被打包进首屏 `index-*.js`）；
     - 若 `editorWebBytes` 或整包 `appLogicalBytes` 因新增按需 chunk 超出当前 `Configurations/release-size-budget.json` 阈值，基于实测字节数留出合理小幅余量（如 `< 10%`）同步更新 `Configurations/release-size-budget.json`，并运行 `./script/build_and_run.sh --release --build-only` 与发布清单测试验证预算门禁通过。

4. **关键体验逐项人工/快照抽检清单**
   - [ ] 打开仓库自身 `README.md` 与 `docs/DEVELOPMENT.md`：`README.md` 首行带图标标题正常作为 HTML 预览渲染而非源码框；点击 `docs/DEVELOPMENT.md` 底部的 `[架构](ARCHITECTURE.md)` 能直接打开对应文档。
   - [ ] 窗口拉宽至 `1080pt` 时搜索框维持封顶宽度且与右侧按钮中间留空；缩窄至 `480pt` 时右侧「目录、外观、编辑」三个按钮统一收进单个圆形 `…` 更多按钮。
   - [ ] 搜索框在 `0` 处或 `1` 处匹配时不显示上下箭头，`≥ 2` 处时显示；右侧图标为调节图标；点选「替换」再关闭弹窗后，重新点开调节下拉默认勾选在「查找」。
   - [ ] 左侧锚点导轨为统一短横条，hover 时伸长，且鼠标可平滑移入气泡卡片点击其中的子标题跳转。
   - [ ] 右侧仅有一根无轨道圆角胶囊滚动条，闲置自动淡出隐藏，外接鼠标与触控板一致，正文左右边距严格对称。
