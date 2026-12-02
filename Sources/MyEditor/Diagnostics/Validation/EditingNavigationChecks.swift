#if DEBUG
    import AppKit
    import ManuscriptCore

    @MainActor enum EditingNavigationChecks {
        static func run(application: ApplicationController, directory: URL) async throws -> [String]
        {
            var checks: [String] = []
            func expect(_ condition: Bool, _ message: String) throws {
                guard condition else { throw FeatureIntegrationChecks.Failure(message: message) }
                checks.append(message)
            }
            func wait(_ name: String, until predicate: () -> Bool) async throws {
                for _ in 0..<250 {
                    if predicate() { return }
                    try await Task.sleep(for: .milliseconds(40))
                }
                throw FeatureIntegrationChecks.Failure(message: name)
            }
            let location = directory.appendingPathComponent("链接来源", isDirectory: true)
            try FileManager.default.createDirectory(at: location, withIntermediateDirectories: true)
            let origin = location.appendingPathComponent("索引.md")
            let target = directory.appendingPathComponent("目标 文稿.md")
            let padding = String(repeating: "长段落。\n\n", count: 60)
            let start =
                "# 起点\n\n[文内](#末章) · [跨文件](<../目标 文稿.md#第二章>)\n\n" + padding + "## 末章\n\n" + padding
            let original = "# 标题\n\n原文\n\n" + padding + "## 第二章\n\n" + padding
            try start.write(to: origin, atomically: true, encoding: .utf8)
            try original.write(to: target, atomically: true, encoding: .utf8)
            application.open([origin])
            await application.waitForValidationOpen()
            guard let sender = application.activeSession,
                let first = application.editor(for: sender) as? MarkdownWebEditor.Coordinator
            else { throw FeatureIntegrationChecks.Failure(message: "Link source opens") }
            try await wait("Link source ready") { sender.editorReady }
            _ = try await first.evaluateForValidation(
                "document.querySelector('.document-content a').click(); return true")
            try await wait("In-page anchor updates reading history") {
                sender.canNavigateBack && sender.activeHeadingID == sender.outline.last?.id
            }
            try expect(
                try await first.evaluateForValidation(
                    """
                    for (let n = 0; n < 100; n++) {
                        const headings = document.querySelectorAll('.document-content h2');
                        if (Math.abs(headings[0].getBoundingClientRect().top) < 100) return true;
                        await new Promise(resolve => setTimeout(resolve, 20));
                    }
                    return false;
                    """) as? Bool == true, "An anchor scrolls to the corresponding rendered heading"
            )
            application.navigateHistory(sender, forward: false)
            try await wait("Back restores forward availability") { sender.canNavigateForward }
            try expect(
                try await first.evaluateForValidation("return window.scrollY < 2") as? Bool == true,
                "Back returns to the reading position before the anchor")
            application.navigateHistory(sender, forward: true)
            try await wait("Forward restores the destination") {
                !sender.canNavigateForward && sender.activeHeadingID == sender.outline.last?.id
            }
            _ = try await first.evaluateForValidation(
                "document.querySelectorAll('.document-content a')[1].click(); return true")
            try await wait("Relative link opens its target tab") {
                application.activeSession?.url?.lastPathComponent == target.lastPathComponent
            }
            guard let session = application.activeSession,
                let bridge = application.editor(for: session) as? MarkdownWebEditor.Coordinator
            else { throw FeatureIntegrationChecks.Failure(message: "Relative link resolves") }
            try await wait("Cross-document fragment reaches the requested heading") {
                session.editorReady && session.outline.count == 2
                    && session.activeHeadingID == session.outline.last?.id
            }
            try expect(
                !sender.hasDraft && !session.hasDraft, "Following links leaves both documents clean"
            )
            _ = try await bridge.evaluateForValidation(
                """
                const p = [...document.querySelectorAll('.document-content p')].find(p => p.textContent === '原文');
                p.scrollIntoView({block:'center', behavior:'instant'});
                const run = document.createRange(); run.selectNodeContents(p);
                const rect = run.getBoundingClientRect();
                p.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true, clientX:rect.left+2, clientY:rect.top+rect.height/2}));
                return true;
                """)
            application.toggleEditing(session)
            let caretAtParagraph =
                try await bridge.evaluateForValidation(
                    """
                    for (let n = 0; n < 100; n++) {
                        const node = window.getSelection()?.anchorNode;
                        if (node?.parentElement?.closest('p')?.textContent === '原文') return true;
                        await new Promise(resolve => setTimeout(resolve, 20));
                    }
                    return false;
                    """) as? Bool
            try expect(
                caretAtParagraph == true, "Editing places the cursor in the clicked paragraph")
            _ = try await bridge.evaluateForValidation(
                "return await window.MyEditor.validationEditBlock(1, 'A')")
            _ = await application.flushEditor(session)
            let rich = original.replacingOccurrences(of: "原文", with: "原文A")
            try expect(session.source == rich, "Rich edit affects only the selected paragraph")
            session.showsSource = true
            let switched =
                try await bridge.evaluateForValidation(
                    """
                    for (let n = 0; n < 100; n++) {
                        if (document.querySelector('.source-document .cm-content[contenteditable="true"]')) return true;
                        await new Promise(resolve => setTimeout(resolve, 20));
                    }
                    return false;
                    """) as? Bool
            try expect(switched == true, "Full-document source is editable in edit mode")
            let search = application.searching.state(for: session)
            search.query = "原文A"
            search.replacement = "源码B"
            application.searching.search(session)
            try await wait("Source search resolves") { !search.isSearching && search.count == 1 }
            application.searching.replace(session, all: true)
            let edited = rich.replacingOccurrences(of: "原文A", with: "源码B")
            try await wait("Source replacement reaches the native session") {
                session.source == edited
            }
            application.searching.end(session)
            session.showsSource = false
            let rendered =
                try await bridge.evaluateForValidation(
                    """
                    for (let n = 0; n < 100; n++) {
                        if (!MyEditor.inspect().showsSource && document.querySelector('.document-content')?.textContent.includes('源码B'))
                            return MyEditor.inspect().mountCount === 1;
                        await new Promise(resolve => setTimeout(resolve, 20));
                    }
                    return false;
                    """) as? Bool
            try expect(rendered == true, "The same rich editor imports the edited source")
            await bridge.undo()
            try expect(session.source == rich, "Undo after switching back reverses the source edit")
            await bridge.undo()
            try expect(
                session.source == original, "A second undo restores the rich edit byte-for-byte")
            await bridge.redo()
            await bridge.redo()
            try expect(
                session.source == edited && (try Data(contentsOf: target)) == Data(edited.utf8),
                "Redo reapplies both edits in order and writes the exact document")
            application.requestClose(session)
            try await wait("Target tab closes") { session.isClosed }
            application.requestClose(sender)
            try await wait("Source tab closes") { sender.isClosed }
            let duplicates = directory.appendingPathComponent("混合换行重复行.md")
            let bytes = "\u{FEFF}同\r\n同\n尾\r\n"
            try bytes.write(to: duplicates, atomically: true, encoding: .utf8)
            application.open([duplicates])
            await application.waitForValidationOpen()
            guard let mixed = application.activeSession,
                let mixedBridge = application.editor(for: mixed) as? MarkdownWebEditor.Coordinator
            else { throw FeatureIntegrationChecks.Failure(message: "Mixed-line document opens") }
            try await wait("Mixed-line editor ready") { mixed.editorReady }
            mixed.showsSource = true
            application.toggleEditing(mixed)
            let sourceReady =
                try await mixedBridge.evaluateForValidation(
                    """
                    for (let n = 0; n < 100; n++) {
                        if (document.querySelector('.source-document .cm-content[contenteditable="true"]')) return true;
                        await new Promise(resolve => setTimeout(resolve, 20));
                    }
                    return false;
                    """) as? Bool
            try expect(sourceReady == true, "A mixed-line document enters source editing in place")
            for (offset, retained) in [(0, "\n"), (2, "\r\n")] {
                let writes = mixed.successfulSaveCount
                let changed =
                    try await mixedBridge.evaluateForValidation(
                        "return MyEditor.validationEditSource(\(offset), \(offset + 2), '')")
                    as? Bool
                try expect(changed == true, "CodeMirror deletes the duplicate at offset \(offset)")
                try await wait("The duplicate deletion autosaves") {
                    mixed.successfulSaveCount > writes
                }
                try expect(
                    try Data(contentsOf: duplicates)
                        == Data(("\u{FEFF}同" + retained + "尾\r\n").utf8),
                    "Deleting at offset \(offset) keeps the other identical line's original terminator"
                )
                await mixedBridge.undo()
                try expect(
                    try Data(contentsOf: duplicates) == Data(bytes.utf8),
                    "Undo after autosave restores every original byte for offset \(offset)")
            }
            application.requestClose(mixed)
            try await wait("Mixed-line tab closes") { mixed.isClosed }
            return checks
        }
    }
#endif
