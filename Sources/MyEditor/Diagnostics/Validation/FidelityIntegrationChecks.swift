#if DEBUG
    import AppKit
    import ManuscriptCore

    /// Editing one block writes that block only; untouched Markdown keeps its bytes.
    @MainActor enum FidelityIntegrationChecks {
        static let source = """
            [unused]: /unused

            Setext 标题
            ==========

            第一段有 _下划线斜体_ 和 __下划线粗体__。

            + 加号列表一
            + 加号列表二

            1) 括号编号
            2) 第二项

            * * *

                缩进代码块
                第二行

            | 左 | 中 | 右 |
            |:---|:---:|---:|
            | a | b | c |

            参考链接 [示例][ref] 与 ![像素][pixel]。

            [ref]: https://example.com "标题"

            <details><summary>HTML</summary>内容</details>

            > [nested]: <https://example.org/nested>
            >
            > 引用正文。

            最后一段。

            [pixel]:
              <data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC>

            """

        static func run(application: ApplicationController, directory: URL) async throws -> [String]
        {
            var checks: [String] = []
            func check(_ condition: Bool, _ message: String) throws {
                guard condition else { throw FeatureIntegrationChecks.Failure(message: message) }
                checks.append(message)
            }
            func wait(_ message: String, until condition: () -> Bool) async throws {
                for _ in 0..<300 {
                    if condition() { return }
                    try await Task.sleep(for: .milliseconds(40))
                }
                throw FeatureIntegrationChecks.Failure(message: message)
            }
            func changedLines(_ text: String) -> [String] {
                let before = source.components(separatedBy: "\n")
                let after = text.components(separatedBy: "\n")
                return (0..<max(before.count, after.count)).compactMap { index in
                    let old = index < before.count ? before[index] : nil
                    let new = index < after.count ? after[index] : nil
                    return old == new ? nil : new ?? "<removed>"
                }
            }
            let url = directory.appendingPathComponent("写法保真验收.md")
            try source.write(to: url, atomically: true, encoding: .utf8)
            application.open([url])
            await application.waitForValidationOpen()
            guard let session = application.activeSession,
                let bridge = application.editor(for: session) as? MarkdownWebEditor.Coordinator
            else { throw FeatureIntegrationChecks.Failure(message: "Fidelity document opens") }
            try await wait("Fidelity editor ready") { session.editorReady }
            let referencesRender =
                try await bridge.evaluateForValidation(
                    """
                    const body = document.querySelector('.document-content');
                    // Image previews mount asynchronously after the editor reports ready.
                    for (let i = 0; i < 100 && !body.querySelector('img[alt="像素"]'); i++)
                        await new Promise(resolve => setTimeout(resolve, 30));
                    const image = body.querySelector('img[alt="像素"]');
                    if (!image) return false;
                    await image.decode();
                    return image.naturalWidth === 1
                        && !!body.querySelector('a[href="https://example.com"]')
                        && body.innerText.trimEnd().endsWith('最后一段。')
                        && ['[unused]:', '[ref]:', '[nested]:', '[pixel]:', 'data:image/png']
                            .every(text => !body.textContent.includes(text))
                        && !body.querySelector('blockquote .source-editor');
                    """) as? Bool
            try check(
                referencesRender == true,
                "Reference targets render at their uses and declarations stay out of the body")
            application.toggleEditing(session)
            try await wait("Fidelity document editable") { session.isEditing }
            let sync =
                try await bridge.evaluateForValidation("return window.MyEditor.inspect().sync")
                as? [String: Any] ?? [:]
            try check(
                sync["preserving"] as? Bool == true && sync["blocks"] as? Int == 14,
                "The source map retains editable blocks and reference declarations")
            // Block index -> the only line expected to change.
            let edits: [(Int, String)] = [
                (0, "Setext 标题改"), (1, "第一段有 _下划线斜体_ 和 __下划线粗体__。改"), (2, "+ 加号列表二改"),
                (3, "2) 第二项改"), (7, "参考链接 [示例][ref] 与 ![像素][pixel]。改"),
                (9, "> 引用正文。改"), (10, "最后一段。改"),
            ]
            for (index, expected) in edits {
                _ = try await bridge.evaluateForValidation(
                    "return await window.MyEditor.validationEditBlock(\(index), '改')")
                _ = await application.flushEditor(session)
                try check(
                    changedLines(session.source) == [expected],
                    "Editing block \(index) rewrites only its own line")
                await bridge.undo()
                _ = await application.flushEditor(session)
                try check(
                    session.source == source && !session.hasDraft,
                    "Undo in block \(index) restores the original bytes")
            }
            _ = try await bridge.evaluateForValidation(
                "return await window.MyEditor.validationEdit('新增段落。')")
            _ = await application.flushEditor(session)
            try check(
                session.source
                    == source.replacingOccurrences(
                        of: "最后一段。\n\n[pixel]:", with: "最后一段。\n\n新增段落。\n\n[pixel]:"),
                "Appending visible text keeps leading, interior and trailing definitions in place")
            await bridge.undo()
            _ = await application.flushEditor(session)
            try check(
                session.source == source, "Undoing the appended paragraph restores every byte")
            _ = try await bridge.evaluateForValidation(
                "return await window.MyEditor.validationEditBlock(10, '改')")
            try check(
                await application.save(session, reason: .explicit), "Edited document saves")
            try check(
                try String(contentsOf: url, encoding: .utf8)
                    == source.replacingOccurrences(of: "最后一段。", with: "最后一段。改"),
                "The saved file differs from the original by the edited words only")
            application.requestClose(session)
            try await wait("Fidelity document closes") { session.isClosed }

            // Footnotes and inline math stay literal; the rest of the paragraph renders.
            let notes = "正文有 **粗体**、脚注[^1] 和公式 $E=mc^2$。\n\n[^1]: 脚注内容。\n"
            let notesURL = directory.appendingPathComponent("脚注公式验收.md")
            try notes.write(to: notesURL, atomically: true, encoding: .utf8)
            application.open([notesURL])
            await application.waitForValidationOpen()
            guard let noted = application.activeSession,
                let notedBridge = application.editor(for: noted) as? MarkdownWebEditor.Coordinator
            else { throw FeatureIntegrationChecks.Failure(message: "Footnote document opens") }
            try await wait("Footnote editor ready") { noted.editorReady }
            let rendered =
                try await notedBridge.evaluateForValidation(
                    "const p = document.querySelector('.document-content p'); return { strong: !!p?.querySelector('strong'), raw: p ? p.querySelectorAll('[data-lexical-decorator]').length : 0, identical: window.MyEditor.inspect().source === \(String(reflecting: notes)) }"
                ) as? [String: Any] ?? [:]
            try check(
                rendered["strong"] as? Bool == true && rendered["raw"] as? Int == 2
                    && rendered["identical"] as? Bool == true,
                "A paragraph with a footnote and inline math renders, keeping both literal")
            application.toggleEditing(noted)
            try await wait("Footnote document editable") { noted.isEditing }
            _ = try await notedBridge.evaluateForValidation(
                "return await window.MyEditor.validationEditBlock(0, '')")
            _ = try await notedBridge.evaluateForValidation(
                "return await window.MyEditor.validationEditBlock(0, '续')")
            _ = await application.flushEditor(noted)
            try check(
                noted.source.hasPrefix("正文有 **粗体**、脚注[^1] 和公式 $E=mc^2$。")
                    && noted.source.contains("[^1]: 脚注内容。"),
                "Editing that paragraph keeps the footnote and the formula as written")
            await application.save(noted, reason: .explicit)
            application.requestClose(noted)
            try await wait("Footnote document closes") { noted.isClosed }
            checks += try await EditingNavigationChecks.run(
                application: application, directory: directory)
            checks += try await ReadingIntegrationChecks.run(
                application: application, directory: directory)
            return checks
        }
    }
#endif
