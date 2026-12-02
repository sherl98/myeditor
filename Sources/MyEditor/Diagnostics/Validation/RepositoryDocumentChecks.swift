#if DEBUG
    import AppKit
    import ManuscriptCore

    /// Open actual repository documents in reading mode, retaining the bundle samples for byte comparison.
    @MainActor enum RepositoryDocumentChecks {
        static func run(application: ApplicationController, directory: URL) async throws -> [String]
        {
            typealias Failure = FeatureIntegrationChecks.Failure
            guard let bundled = Bundle.main.resourceURL?.appending(path: "Validation/Repository")
            else {
                throw Failure(message: "Validation bundle contains repository fixtures")
            }
            let working = directory.appending(path: "repository-docs-" + UUID().uuidString)
            try FileManager.default.copyItem(at: bundled, to: working)
            let names = ["README.md", "docs/DEVELOPMENT.md", "docs/ARCHITECTURE.md"]
            let urls = names.map { working.appending(path: $0) }
            for url in urls {
                try FileManager.default.setAttributes(
                    [.posixPermissions: 0o444], ofItemAtPath: url.path)
            }
            var checks: [String] = []
            func wait(_ message: String, until condition: () async throws -> Bool) async throws {
                for _ in 0..<200 {
                    if try await condition() {
                        checks.append(message)
                        return
                    }
                    try await Task.sleep(for: .milliseconds(40))
                }
                throw Failure(message: message)
            }
            func open(_ url: URL) async throws -> (DocumentSession, MarkdownWebEditor.Coordinator) {
                application.open([url])
                await application.waitForValidationOpen()
                guard let session = application.activeSession, session.url == url,
                    let bridge = application.editor(for: session) as? MarkdownWebEditor.Coordinator
                else {
                    throw Failure(message: "Open the repository copy of " + url.lastPathComponent)
                }
                try await wait(url.lastPathComponent + " loads in reading mode") {
                    session.editorReady && !session.isEditing
                }
                return (session, bridge)
            }

            let (readme, readmeBridge) = try await open(urls[0])
            guard let window = application.validationWindow(for: readme),
                let install = readme.outline.first(where: { $0.title == "安装" })
            else {
                throw Failure(message: "README exposes its 安装 heading")
            }
            window.setFrame(
                NSRect(origin: window.frame.origin, size: ReaderPreferences.minimumWindowSize),
                display: true)
            try await wait("The repository README title renders with its local logo") {
                try await readmeBridge.evaluateForValidation(
                    """
                    const title = document.querySelector('[data-html-preview] h1');
                    const image = title?.querySelector('img');
                    return title?.textContent.trim() === 'MyEditor' && image?.complete &&
                      image.naturalWidth > 0 && new URL(image.src).searchParams.get('path') === 'Resources/MyEditor.png';
                    """) as? Bool == true
            }
            application.navigate(readme, to: install.id)
            try await wait(
                "Choosing 安装 in the outline scrolls to the Markdown heading below the HTML title"
            ) {
                guard readme.activeHeadingID == install.id else { return false }
                return try await readmeBridge.evaluateForValidation(
                    """
                    const target = [...document.querySelectorAll('.document-content h2')].find(h => h.textContent.trim() === '安装');
                    if (!target) return false;
                    const rect = target.getBoundingClientRect();
                    const desired = scrollY + rect.top - (parseFloat(getComputedStyle(target).scrollMarginTop) || 0);
                    const limit = document.scrollingElement.scrollHeight - innerHeight;
                    return scrollY > 0 && Math.abs(scrollY - Math.min(desired, limit)) < 2 && rect.top >= -1 && rect.top < innerHeight;
                    """) as? Bool == true
            }

            let (guide, guideBridge) = try await open(urls[1])
            let destination =
                try await guideBridge.evaluateForValidation(
                    """
                    const link = [...document.querySelectorAll('.document-content a')].findLast(a => a.textContent.trim() === '架构');
                    const href = link?.getAttribute('href') || '(missing)';
                    if (href === 'ARCHITECTURE.md') link.click();
                    return href;
                    """) as? String
            guard destination == "ARCHITECTURE.md" else {
                throw Failure(
                    message: "The development guide architecture link points to "
                        + (destination ?? "(missing)"))
            }
            try await wait("Clicking 架构 in DEVELOPMENT.md activates its sibling ARCHITECTURE.md") {
                application.activeSession?.url == urls[2]
                    && application.activeSession?.editorReady == true
            }
            guard let architecture = application.activeSession,
                architecture.outline.first?.title == "架构"
            else { throw Failure(message: "Architecture document has the expected content") }

            for (index, session) in [readme, guide, architecture].enumerated() {
                let original = try Data(contentsOf: bundled.appending(path: names[index]))
                guard !session.hasUnsavedChanges, !session.canUndo,
                    Data(session.source.utf8) == original
                else {
                    throw Failure(message: names[index] + " acquired edits while reading")
                }
                application.requestClose(session)
                try await wait(names[index] + " closes without edits") { session.isClosed }
                guard try Data(contentsOf: urls[index]) == original else {
                    throw Failure(message: names[index] + " changed on disk")
                }
            }
            checks.append("All three repository documents remain byte-identical after closing")
            return checks
        }
    }
#endif
