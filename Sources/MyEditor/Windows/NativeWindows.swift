import AppKit
import ManuscriptCore
import SwiftUI

final class DocumentWindow: NSWindow {
    var openDocument: (() -> Void)?
    override func newWindowForTab(_ sender: Any?) { openDocument?() }
}

@MainActor
final class ReaderWindowController: NSWindowController, NSWindowDelegate, NSToolbarDelegate,
    NSMenuDelegate
{
    let session: DocumentSession
    unowned let application: ApplicationController
    var permitClose = false
    private static let searchItem = NSToolbarItem.Identifier("reader.search")
    private static let chapterItem = NSToolbarItem.Identifier("reader.chapters")
    private static let controlsItem = NSToolbarItem.Identifier("reader.controls")
    private static let moreItem = NSToolbarItem.Identifier("reader.more")
    private static let compactThreshold: CGFloat = 600
    private var isCompact: Bool
    private var searchWidth: NSLayoutConstraint?
    private let titlePresentation = DocumentTitlePresentation()

    init(session: DocumentSession, application: ApplicationController) {
        self.session = session
        self.application = application
        let size = application.preferences.windowSize
        isCompact = size.width < Self.compactThreshold
        let window = DocumentWindow(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered,
            defer: false)
        window.title = session.displayName
        window.titleVisibility = .hidden
        window.representedURL = session.url
        window.isDocumentEdited = session.isUntitled || session.hasUnsavedChanges
        window.tabbingIdentifier = "MyEditor.documents"
        window.tabbingMode = .preferred
        window.acceptsMouseMovedEvents = true
        window.tab.title = session.displayName
        window.tab.attributedTitle = Self.tabTitle(session.displayName)
        window.tab.toolTip = session.url?.path ?? "尚未保存"
        window.isRestorable = false
        window.isReleasedWhenClosed = false
        window.minSize = ReaderPreferences.minimumWindowSize
        window.center()
        super.init(window: window)
        window.delegate = self
        window.openDocument = { [weak application] in application?.openPicker() }
        let tabActions = NSHostingView(
            rootView: DocumentTitleView(
                session: session, application: application, presentation: titlePresentation
            ) { [weak self] in
                self?.activateTabActions()
            })
        tabActions.setContentHuggingPriority(.required, for: .horizontal)
        tabActions.setContentCompressionResistancePriority(.required, for: .horizontal)
        window.tab.accessoryView = tabActions
        tabActions.widthAnchor.constraint(equalToConstant: 22).isActive = true
        tabActions.heightAnchor.constraint(equalToConstant: 24).isActive = true
        window.contentView = FileDropHostingView(
            rootView: ReaderView(session: session, application: application),
            application: application)
        let toolbar = NSToolbar(identifier: "MyEditor.documentToolbar")
        toolbar.delegate = self
        toolbar.displayMode = .iconOnly
        toolbar.allowsUserCustomization = false
        window.toolbar = toolbar
        window.toolbarStyle = .unified
        window.setFrame(NSRect(origin: window.frame.origin, size: size), display: false)
        window.minSize = ReaderPreferences.minimumWindowSize
        updateToolbarLayout()
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }
    private static func tabTitle(_ title: String) -> NSAttributedString {
        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = .center
        paragraph.lineBreakMode = .byTruncatingTail
        return NSAttributedString(string: title, attributes: [.paragraphStyle: paragraph])
    }
    private func activateTabActions() {
        guard let window else { return }
        if let group = window.tabGroup, group.selectedWindow !== window {
            group.selectedWindow = window
            window.makeKeyAndOrderFront(nil)
        }
        titlePresentation.isShowingActions.toggle()
    }
    /// Assign only what changed: resetting the title or represented URL makes
    /// AppKit refresh the title bar and re-query the text input client.
    func updateDocumentMetadata() {
        guard let window else { return }
        let name = session.displayName
        if window.title != name {
            window.title = name
            window.tab.title = name
            window.tab.attributedTitle = Self.tabTitle(name)
        }
        if window.representedURL != session.url { window.representedURL = session.url }
        let toolTip = session.url?.path ?? "尚未保存"
        if window.tab.toolTip != toolTip { window.tab.toolTip = toolTip }
        let edited = session.isUntitled || session.hasUnsavedChanges
        if window.isDocumentEdited != edited { window.isDocumentEdited = edited }
    }
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if permitClose { return true }
        application.requestClose(session)
        return false
    }
    func windowDidBecomeKey(_ notification: Notification) { application.activate(session) }
    func windowDidResignKey(_ notification: Notification) {
        Task { await application.save(session, reason: .focusLoss) }
    }
    func windowWillResize(_ sender: NSWindow, to frameSize: NSSize) -> NSSize {
        NSSize(
            width: max(frameSize.width, ReaderPreferences.minimumWindowSize.width),
            height: max(frameSize.height, ReaderPreferences.minimumWindowSize.height))
    }
    func windowDidEndLiveResize(_ notification: Notification) { rememberSize() }
    func windowDidResize(_ notification: Notification) {
        updateToolbarLayout()
        if window?.inLiveResize == false { rememberSize() }
    }
    private func rememberSize() {
        if let size = window?.frame.size, window?.styleMask.contains(.fullScreen) == false {
            application.preferences.rememberWindowSize(size)
        }
    }
    // Keep the search field alive across breakpoints so resizing preserves typing and focus.
    private func updateToolbarLayout() {
        guard let window, let toolbar = window.toolbar else { return }
        let compact = window.frame.width < Self.compactThreshold
        if compact != isCompact {
            isCompact = compact
            for index in toolbar.items.indices.reversed() where index > 1 {
                toolbar.removeItem(at: index)
            }
            for identifier in trailingToolbarItems {
                toolbar.insertItem(withItemIdentifier: identifier, at: toolbar.items.count)
            }
        }
        searchWidth?.constant = preferredSearchWidth(window.frame.width)
    }

    private func preferredSearchWidth(_ width: CGFloat) -> CGFloat {
        // Reserve the window controls and native item margins before assigning flexible space.
        min(320, max(190, width - (isCompact ? 216 : 360)))
    }

    private var trailingToolbarItems: [NSToolbarItem.Identifier] {
        isCompact ? [Self.moreItem] : [Self.chapterItem, .space, Self.controlsItem]
    }

    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [
            Self.searchItem, .flexibleSpace, Self.chapterItem, .space, Self.controlsItem,
            Self.moreItem,
        ]
    }

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [Self.searchItem, .flexibleSpace] + trailingToolbarItems
    }
    func toolbar(
        _ toolbar: NSToolbar, itemForItemIdentifier identifier: NSToolbarItem.Identifier,
        willBeInsertedIntoToolbar flag: Bool
    ) -> NSToolbarItem? {
        let item = NSToolbarItem(itemIdentifier: identifier)
        if identifier == Self.searchItem {
            item.label = "搜索全文"
            let host = NSHostingView(
                rootView: DocumentSearchView(
                    session: session, application: application,
                    state: application.searching.state(for: session)))
            let width = host.widthAnchor.constraint(
                equalToConstant: preferredSearchWidth(window?.frame.width ?? 640))
            width.isActive = true
            searchWidth = width
            item.view = host
            // Keep the search field and its actions inside one native toolbar container.
            item.isBordered = true
            // ⌘F needs the field in the toolbar, not in the overflow menu.
            item.visibilityPriority = .user
        } else if identifier == Self.chapterItem {
            item.label = "目录"
            item.view = NSHostingView(
                rootView: ChapterMenu(session: session, application: application).frame(
                    width: 48, height: 32))
        } else if identifier == Self.controlsItem {
            item.label = "阅读设置与编辑"
            let host = NSHostingView(
                rootView: ReaderControls(session: session, application: application).frame(
                    height: 32))
            host.setContentHuggingPriority(.required, for: .horizontal)
            host.setContentCompressionResistancePriority(.required, for: .horizontal)
            item.view = host
        } else if identifier == Self.moreItem {
            let button = NSButton(
                image: NSImage(systemSymbolName: "ellipsis", accessibilityDescription: "更多")!,
                target: self, action: #selector(showMoreMenu(_:)))
            button.bezelStyle = .circular
            button.imagePosition = .imageOnly
            button.setAccessibilityLabel("更多")
            button.toolTip = "更多"
            button.widthAnchor.constraint(equalToConstant: 28).isActive = true
            button.heightAnchor.constraint(equalToConstant: 28).isActive = true
            let menu = NSMenu(title: "更多")
            menu.delegate = self
            button.menu = menu
            item.view = button
            item.label = "更多"
            item.visibilityPriority = .user
        } else {
            return nil
        }
        return item
    }
    @objc private func showMoreMenu(_ sender: NSButton) {
        sender.menu?.popUp(
            positioning: nil, at: NSPoint(x: 0, y: sender.bounds.minY - 3), in: sender)
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        menu.autoenablesItems = false
        let chapters = NSMenu(title: "目录")
        chapters.autoenablesItems = false
        let directory = menu.addItem(withTitle: "目录", action: nil, keyEquivalent: "")
        directory.submenu = chapters
        if session.outline.isEmpty {
            chapters.addItem(withTitle: "文档没有标题", action: nil, keyEquivalent: "").isEnabled = false
        }
        for heading in session.outline {
            let item = chapters.addItem(
                withTitle: heading.title, action: #selector(navigateFromMenu(_:)), keyEquivalent: ""
            )
            item.target = self
            item.representedObject = heading.id
            item.indentationLevel = max(0, heading.level - 1)
            item.state = heading.id == session.activeHeadingID ? .on : .off
            item.isEnabled = session.editorReady && !session.isClosing
        }
        menu.addItem(.separator())
        let appearance = NSMenu(title: "外观")
        appearance.autoenablesItems = false
        menu.addItem(withTitle: "外观", action: nil, keyEquivalent: "").submenu = appearance
        for theme in ReaderAppearance.allCases {
            let item = appearance.addItem(
                withTitle: theme.title, action: #selector(changeTheme(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = theme.rawValue
            item.state = theme == application.preferences.appearance ? .on : .off
        }
        menu.addItem(.separator())
        let edit = menu.addItem(
            withTitle: session.isEditing ? "完成" : "编辑",
            action: #selector(toggleEditingFromMenu(_:)), keyEquivalent: "")
        edit.target = self
        edit.isEnabled = session.editorReady && !session.isClosing
    }
    @objc private func navigateFromMenu(_ sender: NSMenuItem) {
        if let id = sender.representedObject as? String { application.navigate(session, to: id) }
    }
    @objc private func changeTheme(_ sender: NSMenuItem) {
        if let value = sender.representedObject as? String,
            let theme = ReaderAppearance(rawValue: value)
        {
            application.setAppearance(theme)
        }
    }
    @objc private func toggleEditingFromMenu(_ sender: NSMenuItem) {
        application.toggleEditing(session)
    }
}

@MainActor
final class WelcomeWindowController: NSWindowController, NSWindowDelegate {
    unowned let application: ApplicationController
    init(controller: ApplicationController) {
        application = controller
        let desiredFrameSize = controller.preferences.windowSize
        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: desiredFrameSize),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered, defer: false)
        window.title = "MyEditor"
        window.titlebarAppearsTransparent = true
        window.titlebarSeparatorStyle = .none
        window.minSize = ReaderPreferences.minimumWindowSize
        window.tabbingMode = .disallowed
        window.isRestorable = false
        window.isReleasedWhenClosed = false
        window.center()
        window.contentView = FileDropHostingView(
            rootView: WelcomeView(application: controller), application: controller)
        super.init(window: window)
        window.delegate = self
        window.setFrame(NSRect(origin: window.frame.origin, size: desiredFrameSize), display: false)
        window.minSize = ReaderPreferences.minimumWindowSize
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }
    func windowDidBecomeKey(_ notification: Notification) { application.activeDocumentID = nil }
    func windowWillResize(_ sender: NSWindow, to frameSize: NSSize) -> NSSize {
        NSSize(
            width: max(frameSize.width, ReaderPreferences.minimumWindowSize.width),
            height: max(frameSize.height, ReaderPreferences.minimumWindowSize.height))
    }
    func windowDidEndLiveResize(_ notification: Notification) {
        if let size = window?.frame.size { application.preferences.rememberWindowSize(size) }
    }
    func windowDidResize(_ notification: Notification) {
        if window?.inLiveResize == false, let size = window?.frame.size {
            application.preferences.rememberWindowSize(size)
        }
    }
}
