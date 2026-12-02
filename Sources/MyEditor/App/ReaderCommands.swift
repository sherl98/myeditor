import AppKit
import SwiftUI

struct ReaderCommands: Commands {
    let application: ApplicationController
    var body: some Commands {
        CommandGroup(replacing: .newItem) {
            Button("新建文稿", action: application.newDocument).keyboardShortcut("n")
                .disabled(application.isQuitting)
            Button("打开文档…", action: application.openPicker).keyboardShortcut("o")
            Menu("打开最近使用") {
                let recents = application.recentDocuments
                ForEach(recents.entries) { entry in
                    let name = entry.url.lastPathComponent
                    let sameName = recents.entries.contains {
                        $0.id != entry.id && $0.url.lastPathComponent == name
                    }
                    Button(
                        sameName ? "\(name) — \(entry.url.deletingLastPathComponent().path)" : name
                    ) {
                        application.openRecent(entry)
                    }
                }
                Divider()
                Button("清空菜单", action: recents.clear).disabled(recents.entries.isEmpty)
            }
        }
        CommandGroup(replacing: .saveItem) {
            Button("保存", action: application.saveActive)
                .keyboardShortcut("s")
                .disabled(
                    application.activeSession == nil
                        || application.activeSession?.isComposing == true)
            Button("另存为…") {
                if let session = application.activeSession {
                    Task { await application.saveCopy(session) }
                }
            }.keyboardShortcut("s", modifiers: [.command, .shift])
                .disabled(application.activeSession == nil)
            Divider()
            Button(application.activeSession == nil ? "关闭窗口" : "关闭文档") {
                application.closeKeyWindow()
            }.keyboardShortcut("w")
                .disabled(application.isQuitting)
        }
        CommandGroup(replacing: .undoRedo) {
            Button("撤销", action: application.performUndo).keyboardShortcut("z").disabled(
                !application.nativeTextFocused && !application.canUndo)
            Button("重做", action: application.performRedo).keyboardShortcut(
                "z", modifiers: [.command, .shift]
            ).disabled(!application.nativeTextFocused && !application.canRedo)
        }
        CommandGroup(after: .textEditing) {
            Divider()
            Button("查找…") { application.searching.focus() }.keyboardShortcut("f")
                .disabled(application.activeSession == nil)
            Button("查找并替换…") { application.searching.focus(replace: true) }.keyboardShortcut(
                "f", modifiers: [.command, .option]
            )
            .disabled(application.activeSession == nil)
            Button("查找下一处") {
                if let session = application.activeSession {
                    application.searching.findNext(session, by: 1)
                }
            }.keyboardShortcut("g")
                .disabled(application.activeSession == nil)
            Button("查找上一处") {
                if let session = application.activeSession {
                    application.searching.findNext(session, by: -1)
                }
            }.keyboardShortcut("g", modifiers: [.command, .shift])
                .disabled(application.activeSession == nil)
        }
        CommandMenu("阅读") {
            Button(application.activeSession?.isEditing == true ? "完成" : "编辑") {
                if let session = application.activeSession { application.toggleEditing(session) }
            }.keyboardShortcut("e", modifiers: [.command, .shift]).disabled(
                application.activeSession == nil)
            Divider()
            Button("返回上一位置") {
                if let session = application.activeSession {
                    application.navigateHistory(session, forward: false)
                }
            }.keyboardShortcut("[").disabled(application.activeSession?.canNavigateBack != true)
            Button("前进下一位置") {
                if let session = application.activeSession {
                    application.navigateHistory(session, forward: true)
                }
            }.keyboardShortcut("]").disabled(application.activeSession?.canNavigateForward != true)
            Divider()
            Button("上一章") {
                if let s = application.activeSession { application.navigateRelative(s, by: -1) }
            }.keyboardShortcut(.upArrow, modifiers: [.command, .option])
                .disabled(
                    application.activeSession == nil
                        || application.activeSession?.activePrimaryID
                            == application.activeSession?.primaryHeadings.first?.id
                )
            Button("下一章") {
                if let s = application.activeSession { application.navigateRelative(s, by: 1) }
            }.keyboardShortcut(.downArrow, modifiers: [.command, .option])
                .disabled(
                    application.activeSession == nil
                        || application.activeSession?.activePrimaryID
                            == application.activeSession?.primaryHeadings.last?.id
                )
            Divider()
            Button("放大文字") { application.preferences.changeFont(by: 10) }.keyboardShortcut("+")
                .disabled(application.preferences.fontPercent >= 140)
            Button("缩小文字") { application.preferences.changeFont(by: -10) }.keyboardShortcut("-")
                .disabled(application.preferences.fontPercent <= 80)
            Button("实际字号") { application.preferences.fontPercent = 100 }.keyboardShortcut("0")
        }
    }
}
