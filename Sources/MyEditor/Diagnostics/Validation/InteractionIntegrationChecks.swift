#if DEBUG
    import AppKit
    import ManuscriptCore
    import WebKit

    /// Native interactions: Edit menu routing, toolbar widths, opening files and
    /// network images.
    @MainActor enum InteractionIntegrationChecks {
        static func run(application: ApplicationController, directory: URL) async throws -> [String]
        {
            var checks: [String] = []
            func check(_ condition: Bool, _ message: String) throws {
                guard condition else { throw FeatureIntegrationChecks.Failure(message: message) }
                checks.append(message)
            }
            func wait(_ message: String, until condition: () -> Bool) async throws {
                for _ in 0..<250 {
                    if condition() { return }
                    try await Task.sleep(for: .milliseconds(40))
                }
                throw FeatureIntegrationChecks.Failure(message: message)
            }
            func searchField(_ view: NSView) -> NSSearchField? {
                if let field = view as? NSSearchField { return field }
                return view.subviews.lazy.compactMap { searchField($0) }.first
            }
            let suiteName = "MyEditor.validation.recents." + UUID().uuidString
            let isolatedDefaults = UserDefaults(suiteName: suiteName)!
            defer { isolatedDefaults.removePersistentDomain(forName: suiteName) }
            let paths = (1...11).map {
                RecentDocuments.Entry(path: directory.appendingPathComponent("\($0).md").path)
            }
            isolatedDefaults.set(try JSONEncoder().encode(paths), forKey: "reader.recentDocuments")
            let recents = RecentDocuments(defaults: isolatedDefaults)
            try check(
                recents.entries.map(\.id) == paths.prefix(10).map(\.id),
                "Recent menu restores ten documents in order")
            recents.clear()
            try check(
                RecentDocuments(defaults: isolatedDefaults).entries.isEmpty,
                "Clearing recents persists")
            let url = directory.appendingPathComponent("快捷键验收.md")
            let sectionBody = String(repeating: "这一行用于核对滚动中的章节\n\n", count: 48)
            let original = "# 快捷键\n\n正文段落。\n\n另一个段落。\n\n" + sectionBody + "## 后记\n\n" + sectionBody
            try original.write(to: url, atomically: true, encoding: .utf8)
            application.open([url])
            await application.waitForValidationOpen()
            guard let session = application.activeSession,
                let bridge = application.editor(for: session) as? MarkdownWebEditor.Coordinator,
                let window = application.validationWindow(for: session),
                let host = window.toolbar?.items.first(where: {
                    $0.itemIdentifier.rawValue == "reader.search"
                })?.view,
                let field = searchField(host)
            else { throw FeatureIntegrationChecks.Failure(message: "Interaction fixture opens") }
            window.makeKeyAndOrderFront(nil)
            try await wait("Interaction editor ready") { session.editorReady }
            guard let first = session.outline.first, let last = session.outline.last,
                first.id != last.id
            else {
                throw FeatureIntegrationChecks.Failure(
                    message: "Scrolling fixture has two headings")
            }
            for sourceView in [false, true] {
                session.showsSource = sourceView
                let layout = sourceView ? "source" : "rendered"
                let atEnd =
                    try await bridge.evaluateForValidation(
                        """
                        const frame = () => new Promise(resolve => setTimeout(resolve, 20));
                        const source = () => !!document.querySelector('[data-source-key="source-preview"] .cm-content');
                        for (let i = 0; i < 100 && source() !== \(sourceView); i++) await frame();
                        if (source() !== \(sourceView)) return false;
                        const track = document.querySelector('.page-scrollbar');
                        const thumb = track?.firstElementChild;
                        if (!thumb) return false;
                        const wheel = new WheelEvent('wheel', {bubbles: true, cancelable: true, deltaY: 8, deltaMode: WheelEvent.DOM_DELTA_PIXEL});
                        document.body.dispatchEvent(wheel);
                        window.scrollTo(0, document.scrollingElement.scrollHeight);
                        for (let i = 0; i < 100; i++) {
                          await frame();
                          if (scrollY > 0 && !track.hidden && track.classList.contains('awake') &&
                              +getComputedStyle(thumb).opacity > 0 && +track.getAttribute('aria-valuenow') > 0) {
                            return !wheel.defaultPrevented && thumb.getBoundingClientRect().width === 6;
                          }
                        }
                        return false;
                        """) as? Bool
                try check(
                    atEnd == true,
                    "\(layout): document scroll wakes the capsule and preserves native pixel-wheel handling"
                )
                try await wait("\(layout): scrolling selects the last chapter") {
                    session.activeHeadingID == last.id
                }
                let idle =
                    try await bridge.evaluateForValidation(
                        """
                        const track = document.querySelector('.page-scrollbar');
                        track.dispatchEvent(new PointerEvent('pointerleave'));
                        for (let i = 0; i < 60; i++) {
                          await new Promise(r => setTimeout(r, 40));
                          if (!track.classList.contains('awake') && +getComputedStyle(track.firstElementChild).opacity === 0) return true;
                        }
                        return false;
                        """) as? Bool
                try check(idle == true, "\(layout): the capsule fades after scrolling ends")
                let atStart =
                    try await bridge.evaluateForValidation(
                        """
                        document.querySelector('.page-scrollbar').dispatchEvent(new KeyboardEvent('keydown', {key:'Home', bubbles:true}));
                        return scrollY === 0;
                        """) as? Bool
                try check(
                    atStart == true, "\(layout): the scrollbar Home action returns to the start")
                try await wait("\(layout): scrolling back selects the first chapter") {
                    session.activeHeadingID == first.id
                }
            }
            session.showsSource = false
            try check(
                session.source == original && !session.hasDraft && !session.canUndo,
                "Chapter tracking and scrollbar navigation preserve the source and history")
            application.toggleEditing(session)
            try await wait("Interaction document editable") { session.isEditing }
            let readyForInput =
                try await bridge.evaluateForValidation(
                    """
                    for (let n = 0; n < 100; n++) {
                        const state = MyEditor.inspect();
                        const content = document.querySelector('.document-content');
                        if (!state.showsSource && !state.readOnly && content?.isContentEditable) return true;
                        await new Promise(resolve => setTimeout(resolve, 20));
                    }
                    return false;
                    """) as? Bool
            try check(readyForInput == true, "Rendered view accepts keyboard input")
            _ = try await bridge.evaluateForValidation(
                "return await window.MyEditor.validationEditBlock(1, '已编辑')")
            do {
                try await wait("Document undo becomes available") { application.canUndo }
            } catch {
                let details = try await bridge.evaluateForValidation(
                    """
                    const {canUndo, sequence, showsSource, sync} = MyEditor.inspect();
                    return {canUndo, sequence, showsSource, owner:sync.historyOwner, undoDepth:sync.undoDepth, sourceEdited:sync.sourceEdited};
                    """)
                throw FeatureIntegrationChecks.Failure(
                    message:
                        "Document undo unavailable. Active document matches: \(application.activeSession === session), session.canUndo: \(session.canUndo), Web: \(String(describing: details))"
                )
            }
            let edited = session.source

            // Synthetic key events do not follow the hardware ⌘Z path, so the
            // menu actions are invoked directly with each focus. Earlier groups may
            // have left another app in front.
            NSApp.activate(ignoringOtherApps: true)
            window.makeKeyAndOrderFront(nil)
            application.searching.focus()
            try await wait("Search field focused") { field.currentEditor() != nil }
            guard let editor = field.currentEditor() as? NSTextView else {
                throw FeatureIntegrationChecks.Failure(message: "Field editor exists")
            }
            editor.insertText("abc", replacementRange: editor.selectedRange())
            editor.breakUndoCoalescing()
            try await wait("Query typed") { field.stringValue == "abc" }
            // Focus is refreshed once per event loop pass, as after a real key or click.
            NSApp.updateWindows()
            try await wait("Native text focus is tracked") { application.nativeTextFocused }
            application.performUndo()
            try await Task.sleep(for: .milliseconds(200))
            _ = await application.flushEditor(session)
            try check(
                field.stringValue != "abc", "Undo with the search field focused edits the field")
            try check(
                session.source == edited, "Undo in the search field leaves the document alone")

            application.searching.end(session, returnToDocument: true)
            window.makeFirstResponder(bridge.webView)
            NSApp.updateWindows()
            try await wait("Document focus is tracked") { !application.nativeTextFocused }
            application.performUndo()
            try await wait("Document undo applies") { !session.source.contains("已编辑") }
            try check(true, "Undo with the document focused undoes the document edit")
            let prompt = ((field.placeholderString ?? "") as NSString).size(
                withAttributes: [.font: field.font ?? .systemFont(ofSize: 12)]
            ).width
            for width in [480.0, 640, 960] {
                window.setFrame(
                    NSRect(origin: window.frame.origin, size: NSSize(width: width, height: 700)),
                    display: true)
                try await Task.sleep(for: .milliseconds(300))
                let items = window.toolbar?.visibleItems ?? []
                let visible = items.map(\.itemIdentifier.rawValue).filter {
                    $0.hasPrefix("reader.")
                }
                let expected =
                    width == 480
                    ? ["reader.search", "reader.more"]
                    : ["reader.search", "reader.chapters", "reader.controls"]
                try check(
                    visible == expected,
                    "At \(Int(width)) pt the correct toolbar controls are visible")
                let search = host.convert(host.bounds, to: nil)
                try check(
                    search.width >= 190 && search.width <= 322,
                    "Search stays within its width limits")
                if width == 960,
                    let chapterView = items.first(where: {
                        $0.itemIdentifier.rawValue == "reader.chapters"
                    })?.view
                {
                    let gap = chapterView.convert(chapterView.bounds, to: nil).minX - search.maxX
                    try check(
                        abs(search.width - 320) <= 2 && gap > 32,
                        "Wide search reaches 320 pt with open space before the actions (width=\(search.width), gap=\(gap))"
                    )
                }
                let text =
                    (field.cell as? NSSearchFieldCell)?.searchTextRect(forBounds: field.bounds)
                    .width ?? 0
                try check(
                    text >= prompt + 4,
                    "At \(Int(width)) pt the placeholder fits (\(Int(text)) of \(Int(prompt)) pt)"
                )
            }
            let searchState = application.searching.state(for: session)
            for (query, count) in [("不存在的词", 0), ("正文", 1), ("。", 2), ("", 0)] {
                searchState.query = query
                application.searching.search(session)
                try await wait("Find result count") {
                    !searchState.isSearching && searchState.count == count
                }
                try check(
                    searchState.showsNavigation == (count >= 2),
                    "Search navigation matches the result count (\(count))")
            }
            await application.save(session, reason: .explicit)

            // Other Markdown extensions open; an error alert does not hold later opens.
            window.makeKeyAndOrderFront(nil)
            let other = directory.appendingPathComponent("扩展名验收.markdown")
            try "# 另一种扩展名\n".write(to: other, atomically: true, encoding: .utf8)
            let rejected = directory.appendingPathComponent("不是文档.txt")
            try "text".write(to: rejected, atomically: true, encoding: .utf8)
            application.open([rejected])
            await application.waitForValidationOpen()
            try await wait("The document presents its unsupported-file sheet") {
                window.attachedSheet != nil
            }
            application.open([other])
            await application.waitForValidationOpen()
            guard let opened = application.activeSession else {
                throw FeatureIntegrationChecks.Failure(message: ".markdown document opens")
            }
            try check(
                opened.url?.pathExtension == "markdown" && window.attachedSheet != nil,
                "A .markdown file opens while the previous error is still shown")
            if let sheet = window.attachedSheet {
                window.endSheet(sheet)
            }
            try await wait(".markdown editor ready") { opened.editorReady }
            application.requestClose(opened)
            try await wait(".markdown document closes") { opened.isClosed }
            application.requestClose(session)
            try await wait("Interaction fixture closes") { session.isClosed }

            let server = try ValidationImageServer()
            defer { server.stop() }
            let origin = try await server.start()
            let imageURL = directory.appendingPathComponent("网络图片验收.md")
            let imageSource = """
                # 图片

                ![Markdown 配图](\(origin)/markdown.png)

                <p><img src="\(origin)/html.png" alt="HTML 配图"></p>
                """
            try imageSource.write(to: imageURL, atomically: true, encoding: .utf8)
            let originalPolicy = application.preferences.loadRemoteImages
            application.preferences.loadRemoteImages = false
            defer { application.preferences.loadRemoteImages = originalPolicy }
            func expectWeb(
                _ bridge: MarkdownWebEditor.Coordinator, _ expression: String, _ message: String
            ) async throws {
                let result =
                    try await bridge.evaluateForValidation(
                        """
                        for (let i = 0; i < 120; i++) {
                          if (\(expression)) return true;
                          await new Promise(resolve => setTimeout(resolve, 40));
                        }
                        return false;
                        """) as? Bool
                try check(result == true, message)
            }
            func openBlocked() async throws -> (DocumentSession, MarkdownWebEditor.Coordinator) {
                let previousRequests = server.requests
                application.open([imageURL])
                await application.waitForValidationOpen()
                guard let session = application.activeSession,
                    let bridge = application.editor(for: session) as? MarkdownWebEditor.Coordinator
                else { throw FeatureIntegrationChecks.Failure(message: "Image document opens") }
                try await wait("Markdown and HTML images both report as blocked") {
                    session.editorReady && application.blockedRemoteImages[session.id] == 2
                }
                try await expectWeb(
                    bridge,
                    """
                    (() => {
                      const pictures = [...document.querySelectorAll('.document-content img[data-blocked-remote-src]')];
                      return pictures.length === 2 && pictures.every(img =>
                        img.complete && img.src.startsWith('data:image/svg+xml;charset=utf-8,%3Csvg') &&
                        decodeURIComponent(img.src).includes(img.alt) && decodeURIComponent(img.src).includes('127.0.0.1'));
                    })()
                    """, "Markdown and HTML placeholders show their description and hostname")
                try await Task.sleep(for: .milliseconds(300))
                try check(
                    server.requests == previousRequests,
                    "Opening this document sends zero image requests")
                return (session, bridge)
            }
            let (pictured, pictureBridge) = try await openBlocked()
            _ = try await pictureBridge.evaluateForValidation(
                "document.querySelector('img[data-blocked-remote-src$=\"/markdown.png\"]').click(); return true"
            )
            try await wait("Clicking one image decrements the blocked count") {
                application.blockedRemoteImages[pictured.id] == 1
            }
            try await expectWeb(
                pictureBridge,
                """
                document.querySelector('img[alt="Markdown 配图"]')?.naturalWidth === 2
                && !!document.querySelector('img[data-blocked-remote-src$="/html.png"]')
                """, "Only the selected image decodes as the two-pixel fixture")
            try check(
                Set(server.requests) == ["/markdown.png"],
                "Only the selected Markdown URL reaches the HTTP server")

            _ = try await pictureBridge.evaluateForValidation(
                "document.querySelector('img[alt=\"Markdown 配图\"]').click(); return true")
            try await expectWeb(
                pictureBridge, "!!document.querySelector('body > .reading-lightbox[open]')",
                "Clicking a loaded image opens its lightbox outside the document")
            let board = NSPasteboard(name: .init("MyEditor.Validation.Copy"))
            board.clearContents()
            let requestsBeforeCopy = server.requests
            _ = try await pictureBridge.evaluateForValidation(
                """
                [...document.querySelectorAll('.reading-lightbox button')].find(item => item.textContent === '复制图片').click();
                return true;
                """)
            try await wait("The lightbox copies the original PNG pixels") {
                guard let data = board.data(forType: .png), let image = NSBitmapImageRep(data: data)
                else {
                    return false
                }
                return image.pixelsWide == 2 && image.pixelsHigh == 1
            }
            try check(
                server.requests == requestsBeforeCopy,
                "Copying an image reuses its authorized bytes")
            _ = try await pictureBridge.evaluateForValidation(
                """
                [...document.querySelectorAll('.reading-lightbox button')].find(item => item.textContent === '关闭').click();
                return true;
                """)
            try await expectWeb(
                pictureBridge, "!document.querySelector('.reading-lightbox')",
                "The lightbox closes cleanly")

            application.allowRemoteImages(pictured)
            try await expectWeb(
                pictureBridge,
                """
                document.querySelector('img[alt="HTML 配图"]')?.naturalWidth === 2
                && !document.querySelector('img[data-blocked-remote-src]')
                """, "Document consent loads the remaining HTML image")
            try check(
                Set(server.requests) == ["/markdown.png", "/html.png"]
                    && application.blockedRemoteImages[pictured.id] == nil
                    && pictured.source == imageSource && !pictured.hasUnsavedChanges
                    && !pictured.canUndo,
                "Both authorized URLs reached the server without changing source or undo history")
            application.requestClose(pictured)
            try await wait("Image document closes") { pictured.isClosed }
            let (reopened, _) = try await openBlocked()
            try check(
                reopened.id != pictured.id && !application.loadsRemoteImages(reopened)
                    && !reopened.canUndo && !reopened.hasDraft
                    && (try Data(contentsOf: imageURL)) == Data(imageSource.utf8),
                "Reopening resets image consent and preserves original file bytes")
            application.requestClose(reopened)
            try await wait("Reopened image document closes") { reopened.isClosed }
            return checks
        }
    }
#endif
