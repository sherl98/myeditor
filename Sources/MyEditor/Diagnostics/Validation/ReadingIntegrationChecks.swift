#if DEBUG
    import AppKit
    import ManuscriptCore

    @MainActor enum ReadingIntegrationChecks {
        static func run(application: ApplicationController, directory: URL) async throws -> [String]
        {
            var checks: [String] = []
            func check(_ condition: Bool, _ message: String) throws {
                guard condition else { throw FeatureIntegrationChecks.Failure(message: message) }
                checks.append(message)
            }
            let root = directory.appending(path: "reading-fixture", directoryHint: .isDirectory)
            let images = root.appending(path: "插图", directoryHint: .isDirectory)
            try FileManager.default.createDirectory(at: images, withIntermediateDirectories: true)
            let icon = images.appending(path: "架构 01[图]#1.svg")
            let svg =
                "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"40\" height=\"20\"><rect width=\"40\" height=\"20\" fill=\"navy\"/></svg>"
            try Data(svg.utf8).write(to: icon)
            let (image, mime) = try DocumentImageHandler.localImage(
                reference: "插图/架构 01[图]%231.svg?size=40#example", directory: root)
            try check(
                image == Data(svg.utf8) && mime == "image/svg+xml",
                "Local image paths preserve Chinese, spaces, brackets and encoded delimiters")
            let other = directory.appending(path: "sibling.svg")
            try Data(svg.utf8).write(to: other)
            let alias = images.appending(path: "alias.svg")
            try FileManager.default.createSymbolicLink(at: alias, withDestinationURL: other)
            let text = images.appending(path: "words.png")
            try Data("ordinary text fixture".utf8).write(to: text)
            for reference in [
                "../sibling.svg", "插图/alias.svg", "插图/words.png", other.absoluteString,
            ] {
                try check(
                    (try? DocumentImageHandler.localImage(reference: reference, directory: root))
                        == nil,
                    "A disallowed local resource is rejected: " + reference)
            }

            let table = Array(repeating: "表格", count: 16).joined(separator: "|")
            let rule = Array(repeating: "---", count: 16).joined(separator: "|")
            let source = """
                <h1><img alt="架构" src="插图/架构%2001%5B图%5D%231.svg"> 标题</h1>

                > [!NOTE]
                > 提示文字。

                用 <kbd>⌘F</kbd> 查看脚注[^注]，公式 $2x^2$。

                $$\u{20}
                \\frac{1}{2}
                $$

                |\(table)|
                |\(rule)|
                |\(table)|

                ```mermaid
                graph LR
                A --> B
                ```

                [^注]: 脚注内容。
                """
            let url = root.appending(path: "阅读增强.md")
            try Data(source.utf8).write(to: url)
            application.open([url])
            await application.waitForValidationOpen()
            guard let session = application.activeSession,
                let bridge = application.editor(for: session) as? MarkdownWebEditor.Coordinator
            else {
                throw FeatureIntegrationChecks.Failure(
                    message: "Reading-enhancement document opens")
            }
            func waitForPage(_ script: String, _ message: String) async throws {
                for _ in 0..<200 {
                    if session.editorReady,
                        (try? await bridge.evaluateForValidation(script)) as? Bool == true
                    {
                        checks.append(message)
                        return
                    }
                    try await Task.sleep(for: .milliseconds(50))
                }
                throw FeatureIntegrationChecks.Failure(message: message)
            }
            try await waitForPage(
                """
                const find = s => document.querySelector(s);
                return !!find('[data-html-preview] h1 img')?.naturalWidth
                    && find('[data-html-preview] kbd')?.textContent === '⌘F'
                    && find('blockquote[data-callout="note"]')?.getAttribute('role') === 'note'
                    && [...(CSS.highlights.get('reader-callout-label') || [])].some(range => range.toString() === 'NOTE')
                    && find('blockquote[data-callout="note"]').textContent.includes('[!NOTE]')
                    && document.querySelectorAll('.reading-math math').length === 2;
                """,
                "Inline and block HTML, callout and two MathML equations render from original Markdown"
            )
            try await waitForPage(
                """
                const scroller = document.querySelector('.reading-table-scroll');
                return !!scroller && scroller.scrollWidth > scroller.clientWidth && document.documentElement.scrollWidth <= innerWidth;
                """, "A wide table scrolls horizontally inside the reading column")
            _ = try await bridge.evaluateForValidation(
                "document.querySelector('[data-note-ref]').focus(); return true")
            try await waitForPage(
                "return document.querySelector('.footnote-card')?.textContent.includes('脚注内容') === true",
                "Focusing the footnote shows its definition")
            _ = try await bridge.evaluateForValidation(
                "document.querySelector('[data-note-ref]').click(); return true")
            try await waitForPage(
                "return !document.querySelector('.footnote-card') && !!document.querySelector('.footnote-definition button')",
                "Footnote links expose the return action")
            _ = try await bridge.evaluateForValidation(
                "document.querySelector('.footnote-definition button').click(); return true")
            try await waitForPage(
                "return !!document.querySelector('.diagram-preview svg')", "Mermaid diagram renders"
            )
            _ = try await bridge.evaluateForValidation(
                "document.querySelector('.diagram-preview svg').dispatchEvent(new MouseEvent('click',{bubbles:true})); return true"
            )
            try await waitForPage(
                "return !!document.querySelector('dialog.reading-lightbox:modal')",
                "The Mermaid diagram opens in a modal lightbox")
            let zoomed =
                try await bridge.evaluateForValidation(
                    """
                    const stage = document.querySelector('.lightbox-stage'), media = stage.querySelector('img');
                    const before = media.getBoundingClientRect().width;
                    stage.dispatchEvent(new WheelEvent('wheel', { deltaY:-35, cancelable:true, bubbles:true }));
                    return media.getBoundingClientRect().width > before;
                    """) as? Bool == true
            try check(zoomed, "The lightbox zooms without scrolling the document")
            let validationClipboard = NSPasteboard(name: .init("MyEditor.Validation.Copy"))
            for (label, type) in [
                ("复制图片", NSPasteboard.PasteboardType.png), ("复制 SVG 源码", .string),
            ] {
                validationClipboard.clearContents()
                _ = try await bridge.evaluateForValidation(
                    """
                    const button = [...document.querySelectorAll('.lightbox-tools button')].find(b => b.textContent === '\(label)');
                    button.click(); return true;
                    """)
                for _ in 0..<120 where validationClipboard.data(forType: type) == nil {
                    try await Task.sleep(for: .milliseconds(35))
                }
                try check(
                    validationClipboard.data(forType: type)?.isEmpty == false,
                    "Mermaid lightbox copies " + label)
            }
            _ = try await bridge.evaluateForValidation(
                "document.querySelector('.reading-lightbox').close(); return true")
            try await waitForPage(
                "return !document.querySelector('.reading-lightbox')",
                "Closing the lightbox restores reading")
            try check(
                session.source == source && !session.hasDraft && !session.canUndo
                    && Data(source.utf8) == (try? Data(contentsOf: url)),
                "Reading HTML, table, math, notes and diagram leaves source and disk bytes unchanged"
            )
            application.requestClose(session)
            return checks
        }
    }
#endif
