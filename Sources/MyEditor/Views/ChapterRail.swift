import ManuscriptCore
import SwiftUI

private struct RailFrames: PreferenceKey {
    static let defaultValue: [String: CGRect] = [:]
    static func reduce(value: inout [String: CGRect], nextValue: () -> [String: CGRect]) {
        value.merge(nextValue(), uniquingKeysWith: { _, new in new })
    }
}

struct ChapterRail: View {
    let session: DocumentSession
    let application: ApplicationController
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var hovered: String?
    @State private var presented: String?
    @State private var cardHovered = false
    @State private var revealTask: Task<Void, Never>?
    @State private var frames: [String: CGRect] = [:]
    @State private var cardHeight: CGFloat = 82
    private let spacing: CGFloat = 12

    var body: some View {
        GeometryReader { geometry in
            let height = geometry.size.height
            let headings = session.primaryHeadings
            let coordinate = "rail-\(session.id)"
            ZStack(alignment: .topLeading) {
                ScrollViewReader { proxy in
                    ScrollView(.vertical) {
                        VStack(spacing: 0) {
                            ForEach(headings) { heading in
                                let highlighted =
                                    hovered == heading.id
                                    || (cardHovered && presented == heading.id)
                                Button {
                                    application.navigate(session, to: heading.id)
                                } label: {
                                    RoundedRectangle(cornerRadius: 2)
                                        .fill(
                                            highlighted
                                                ? Color.primary
                                                : (heading.id == session.activePrimaryID
                                                    ? Color.accentColor
                                                    : Color.secondary.opacity(0.5))
                                        )
                                        .frame(
                                            width: highlighted ? 24 : 10,
                                            height: heading.id == session.activePrimaryID ? 3 : 2
                                        )
                                        .frame(width: 46, height: spacing, alignment: .leading)
                                        .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .padding(.leading, 11)
                                .frame(width: 58, height: spacing, alignment: .leading)
                                .id(heading.id)
                                .animation(
                                    reduceMotion ? nil : .easeOut(duration: 0.12),
                                    value: highlighted
                                )
                                .onHover { inside in
                                    if inside {
                                        setHovered(heading.id)
                                    } else if hovered == heading.id {
                                        setHovered(nil)
                                    }
                                }
                                .background(
                                    GeometryReader { row in
                                        Color.clear.preference(
                                            key: RailFrames.self,
                                            value: [heading.id: row.frame(in: .named(coordinate))])
                                    }
                                )
                                .accessibilityLabel(
                                    "\(heading.title)，约 \(heading.characterCount) 字"
                                )
                                .accessibilityHint("跳转到此章节")
                                .accessibilityAddTraits(
                                    heading.id == session.activePrimaryID ? .isSelected : [])
                            }
                        }
                        .padding(.vertical, 6)
                        .frame(minHeight: height, alignment: .center)
                    }
                    .scrollIndicators(.hidden)
                    .onChange(of: session.activePrimaryID) {
                        guard let id = session.activePrimaryID, let frame = frames[id],
                            frame.minY < 0 || frame.maxY > height
                        else { return }
                        proxy.scrollTo(id, anchor: .center)
                    }
                }
                .frame(width: 58)
                if let presented,
                    let index = session.outline.firstIndex(where: { $0.id == presented }),
                    let frame = frames[presented]
                {
                    let heading = session.outline[index]
                    let children = session.outline[(index + 1)...].prefix {
                        $0.level > heading.level
                    }
                    let tick = frame.midY
                    if tick >= 0 && tick <= height {
                        let center = min(
                            max(tick, cardHeight / 2), max(cardHeight / 2, height - cardHeight / 2))
                        ChapterPreviewCard(
                            heading: heading, children: children, activeID: session.activeHeadingID,
                            maxHeight: height, pointerY: tick - center + cardHeight / 2
                        ) { target in
                            clearHover()
                            application.navigate(session, to: target)
                        }
                        .frame(width: 256)
                        .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) {
                            cardHeight = $0
                        }
                        .onHover { inside in
                            cardHovered = inside
                            updatePreview()
                        }
                        .position(x: 56 + 128, y: center)
                    }
                }
            }
            .coordinateSpace(name: coordinate)
            .onPreferenceChange(RailFrames.self) { frames = $0 }
            .onChange(of: geometry.size) { clearHover() }
        }
        .onChange(of: application.activeDocumentID) {
            if application.activeDocumentID != session.id { clearHover() }
        }
        .onReceive(
            NotificationCenter.default.publisher(for: NSWindow.willStartLiveResizeNotification)
        ) { _ in clearHover() }
        .onChange(of: session.primaryHeadings.map(\.id)) { clearHover() }
        .onDisappear { clearHover() }
    }

    private func setHovered(_ id: String?) {
        guard hovered != id else { return }
        hovered = id
        updatePreview()
    }

    private func updatePreview() {
        revealTask?.cancel()
        if hovered == nil && cardHovered { return }
        if presented != nil, let hovered {
            presented = hovered
            return
        }
        revealTask = Task { @MainActor in
            do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
            presented = hovered
            revealTask = nil
        }
    }
    private func clearHover() {
        revealTask?.cancel()
        revealTask = nil
        hovered = nil
        cardHovered = false
        presented = nil
    }
}

private struct ChapterPreviewCard: View {
    let heading: DocumentHeading
    let children: ArraySlice<DocumentHeading>
    let activeID: String?
    let maxHeight: CGFloat
    let pointerY: CGFloat
    let navigate: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                navigate(heading.id)
            } label: {
                VStack(alignment: .leading, spacing: 6) {
                    Text(heading.title).font(.system(size: 14, weight: .semibold)).lineLimit(3)
                        .fixedSize(horizontal: false, vertical: true)
                    Text("约 \(heading.characterCount.formatted()) 字")
                        .font(.system(size: 13)).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            if !children.isEmpty {
                Divider()
                ScrollView(.vertical) {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(children) { child in
                            Button {
                                navigate(child.id)
                            } label: {
                                Text(child.title)
                                    .font(.system(size: 13))
                                    .lineLimit(1)
                                    .padding(.leading, CGFloat(child.level - heading.level - 1) * 9)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .frame(height: 26)
                                    .contentShape(Rectangle())
                            }
                            .foregroundStyle(child.id == activeID ? Color.accentColor : .primary)
                            .accessibilityAddTraits(child.id == activeID ? .isSelected : [])
                            .help(child.title)
                        }
                    }
                }
                .frame(height: min(208, max(26, maxHeight - 112), CGFloat(children.count) * 26))
            }
        }
        .buttonStyle(.plain)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 14).padding(.leading, 24).padding(.trailing, 18)
        .background {
            ChapterBubble(pointerY: pointerY)
                .fill(Color(nsColor: .controlBackgroundColor))
                .shadow(color: .black.opacity(0.1), radius: 12, y: 5)
        }
        .overlay(
            ChapterBubble(pointerY: pointerY).stroke(
                Color(nsColor: .separatorColor).opacity(0.65), lineWidth: 1))
    }
}

private struct ChapterBubble: Shape {
    let pointerY: CGFloat
    func path(in rect: CGRect) -> Path {
        let left: CGFloat = 7
        let radius: CGFloat = 10
        let tip = min(max(pointerY, radius + 6), rect.height - radius - 6)
        var path = Path()
        path.move(to: CGPoint(x: left + radius, y: 0))
        path.addLine(to: CGPoint(x: rect.width - radius, y: 0))
        path.addQuadCurve(
            to: CGPoint(x: rect.width, y: radius), control: CGPoint(x: rect.width, y: 0))
        path.addLine(to: CGPoint(x: rect.width, y: rect.height - radius))
        path.addQuadCurve(
            to: CGPoint(x: rect.width - radius, y: rect.height),
            control: CGPoint(x: rect.width, y: rect.height))
        path.addLine(to: CGPoint(x: left + radius, y: rect.height))
        path.addQuadCurve(
            to: CGPoint(x: left, y: rect.height - radius), control: CGPoint(x: left, y: rect.height)
        )
        path.addLine(to: CGPoint(x: left, y: tip + 6))
        path.addLine(to: CGPoint(x: 0, y: tip))
        path.addLine(to: CGPoint(x: left, y: tip - 6))
        path.addLine(to: CGPoint(x: left, y: radius))
        path.addQuadCurve(to: CGPoint(x: left + radius, y: 0), control: CGPoint(x: left, y: 0))
        path.closeSubpath()
        return path
    }

}
