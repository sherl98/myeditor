import AppKit
import ImageIO
import ManuscriptCore
import UniformTypeIdentifiers
import WebKit

/// Only the document resource handler can fetch a remote image. The page CSP
/// disallows HTTP images, including any URLs found while parsing an HTML block.
@MainActor
final class DocumentImageHandler: NSObject, WKURLSchemeHandler, WKScriptMessageHandlerWithReply {
    private weak var session: DocumentSession?
    private weak var application: ApplicationController?
    private var revision: UInt64?
    private var allowed = Set<URL>()
    private let cache = NSCache<NSURL, NSData>()
    private var downloads: [URL: Task<(Data, String), Error>] = [:]
    private let network: URLSession
    private var tasks: [ObjectIdentifier: Task<Void, Never>] = [:]
    init(session: DocumentSession, application: ApplicationController) {
        self.session = session
        self.application = application
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        network = URLSession(configuration: configuration)
        super.init()
        cache.totalCostLimit = 48 * 1024 * 1024
    }

    private var pasteboard: NSPasteboard {
        #if DEBUG
            if Bundle.main.object(forInfoDictionaryKey: "NRDiagnosticsDirectory") != nil {
                return NSPasteboard(name: .init("MyEditor.Validation.Copy"))
            }
        #endif
        return .general
    }
    private func beginRevision(_ value: UInt64) {
        guard revision != value else { return }
        revision = value
        for download in downloads.values { download.cancel() }
        downloads.removeAll()
        allowed.removeAll()
        cache.removeAllObjects()
    }

    func userContentController(
        _ controller: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void
    ) {
        guard message.frameInfo.isMainFrame, let session, let body = message.body as? [String: Any],
            body["sessionID"] as? String == session.id.uuidString,
            (body["revision"] as? NSNumber)?.uint64Value == session.documentRevision
        else {
            replyHandler(nil, "文档已切换")
            return
        }
        beginRevision(session.documentRevision)
        switch body["action"] as? String {
        case "allow":
            guard let raw = body["url"] as? String, let url = URL(string: raw),
                Self.isRemote(url)
            else {
                replyHandler(nil, "无效的图片地址")
                return
            }
            allowed.insert(url)
        case "copy":
            guard let src = body["src"] as? String, let url = URL(string: src),
                let data = cache.object(forKey: url as NSURL) as Data?,
                let image = NSImage(data: data), let tiff = image.tiffRepresentation,
                let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:])
            else {
                replyHandler(nil, "图片数据不可用")
                return
            }
            pasteboard.clearContents()
            guard pasteboard.setData(png, forType: .png) else {
                replyHandler(nil, "复制失败")
                return
            }
        case "copyPNG":
            guard let base64 = body["data"] as? String, let data = Data(base64Encoded: base64),
                let image = CGImageSourceCreateWithData(data as CFData, nil),
                CGImageSourceGetType(image) as String? == UTType.png.identifier
            else {
                replyHandler(nil, "无效的图像")
                return
            }
            pasteboard.clearContents()
            guard pasteboard.setData(data, forType: .png) else {
                replyHandler(nil, "复制失败")
                return
            }
        case "copySnapshot":
            guard let view = message.webView, let x = body["x"] as? Double,
                let y = body["y"] as? Double,
                let width = body["width"] as? Double, let height = body["height"] as? Double,
                width > 0, height > 0, let output = body["outputWidth"] as? NSNumber
            else {
                replyHandler(nil, "图像不可用")
                return
            }
            let options = WKSnapshotConfiguration()
            options.rect = CGRect(x: x, y: y, width: width, height: height).intersection(
                view.bounds)
            guard !options.rect.isEmpty else {
                replyHandler(nil, "图像不可用")
                return
            }
            options.snapshotWidth = NSNumber(value: min(8192, max(1, output.intValue)))
            let revision = session.documentRevision
            view.takeSnapshot(with: options) { image, _ in
                guard session.documentRevision == revision, let tiff = image?.tiffRepresentation,
                    let png = NSBitmapImageRep(data: tiff)?.representation(
                        using: .png, properties: [:])
                else {
                    replyHandler(nil, "复制失败")
                    return
                }
                self.pasteboard.clearContents()
                let copied = self.pasteboard.setData(png, forType: .png)
                replyHandler(copied ? true : nil, copied ? nil : "复制失败")
            }
            return
        case "copyText":
            guard let text = body["text"] as? String else {
                replyHandler(nil, "无效的文本")
                return
            }
            pasteboard.clearContents()
            guard pasteboard.setString(text, forType: .string) else {
                replyHandler(nil, "复制失败")
                return
            }
        default:
            replyHandler(nil, "未知操作")
            return
        }
        replyHandler(true, nil)
    }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        let id = ObjectIdentifier(task)
        guard let session, let request = task.request.url,
            let parts = URLComponents(url: request, resolvingAgainstBaseURL: false),
            parts.host == "document",
            parts.queryItems?.first(where: { $0.name == "revision" })?.value
                == String(session.documentRevision),
            let reference = parts.queryItems?.first(where: { $0.name == "path" })?.value
        else {
            task.didFailWithError(CocoaError(.fileReadInvalidFileName))
            return
        }
        let activeRevision = session.documentRevision
        beginRevision(activeRevision)
        let directory = session.url?.deletingLastPathComponent()
        let remote = parts.path == "/remote"
        if remote {
            guard let url = URL(string: reference), Self.isRemote(url),
                allowed.contains(url) || application?.loadsRemoteImages(session) == true
            else {
                task.didFailWithError(CocoaError(.fileReadNoPermission))
                return
            }
        }
        tasks[id] = Task { [weak self] in
            guard let self else { return }
            defer { tasks.removeValue(forKey: id) }
            do {
                let data: Data
                let mime: String
                if remote, let url = URL(string: reference) {
                    if let entry = cache.object(forKey: request as NSURL) {
                        data = entry as Data
                        mime = try Self.imageMIME(data)
                    } else {
                        (data, mime) = try await download(url, cacheKey: request)
                    }
                } else {
                    guard parts.path == "/image", let directory else {
                        throw CocoaError(.fileReadNoPermission)
                    }
                    (data, mime) = try await Task.detached(priority: .userInitiated) {
                        try Self.localImage(reference: reference, directory: directory)
                    }.value
                }
                try Task.checkCancellation()
                guard session.documentRevision == activeRevision else { throw CancellationError() }
                cache.setObject(data as NSData, forKey: request as NSURL, cost: data.count)
                task.didReceive(
                    URLResponse(
                        url: request, mimeType: mime, expectedContentLength: data.count,
                        textEncodingName: nil))
                task.didReceive(data)
                task.didFinish()
            } catch {
                if !Task.isCancelled { task.didFailWithError(error) }
            }
        }
    }
    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        tasks.removeValue(forKey: ObjectIdentifier(task))?.cancel()
    }

    private func download(_ url: URL, cacheKey: URL) async throws -> (Data, String) {
        if let existing = downloads[cacheKey] { return try await existing.value }
        let task = Task { [network] in
            let (data, response) = try await network.data(from: url)
            guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode)
            else { throw URLError(.badServerResponse) }
            return (data, try Self.imageMIME(data))
        }
        downloads[cacheKey] = task
        defer { downloads.removeValue(forKey: cacheKey) }
        return try await task.value
    }

    private nonisolated static func isRemote(_ url: URL) -> Bool {
        ["http", "https"].contains(url.scheme?.lowercased()) && url.host != nil
    }

    nonisolated static func localImage(reference: String, directory: URL) throws -> (Data, String) {
        // The query transport has already decoded its own escaping. Interpret
        // the Markdown URL layer once, after removing literal query/fragment
        // delimiters, so %23 names a file containing a literal hash.
        let encoded = String(reference.prefix { $0 != "#" && $0 != "?" })
        let path = encoded.removingPercentEncoding ?? encoded
        guard !path.isEmpty, !path.hasPrefix("/"), !path.contains("\0"),
            path.range(of: #"^[a-zA-Z][a-zA-Z0-9+.\-]*:"#, options: .regularExpression) == nil
        else { throw CocoaError(.fileReadNoPermission) }
        let root = directory.standardizedFileURL.resolvingSymlinksInPath()
        let file = root.appending(path: path).standardizedFileURL.resolvingSymlinksInPath()
        let components = file.pathComponents
        guard components.count > root.pathComponents.count,
            components.starts(with: root.pathComponents),
            UTType(filenameExtension: file.pathExtension)?.conforms(to: .image) == true,
            try file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true
        else { throw CocoaError(.fileReadNoPermission) }
        let data = try Data(contentsOf: file)
        return (data, try imageMIME(data))
    }
    private nonisolated static func imageMIME(_ data: Data) throws -> String {
        if let source = CGImageSourceCreateWithData(data as CFData, nil),
            CGImageSourceGetCount(source) > 0, let type = CGImageSourceGetType(source) as String?,
            let image = UTType(type), image.conforms(to: .image), let mime = image.preferredMIMEType
        {
            return mime
        }
        let svg = SVGRoot()
        let parser = XMLParser(data: data)
        parser.shouldProcessNamespaces = true
        parser.delegate = svg
        _ = parser.parse()
        guard svg.found else { throw CocoaError(.fileReadCorruptFile) }
        return "image/svg+xml"
    }
}

private final class SVGRoot: NSObject, XMLParserDelegate {
    var found = false
    func parser(
        _ parser: XMLParser, didStartElement elementName: String, namespaceURI: String?,
        qualifiedName qName: String?, attributes attributeDict: [String: String]
    ) {
        found = elementName == "svg" && namespaceURI == "http://www.w3.org/2000/svg"
        parser.abortParsing()
    }
}
