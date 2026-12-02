#if DEBUG
    import Foundation
    import Network

    /// Serves a two-pixel PNG to the image integration fixture and counts actual HTTP requests.
    @MainActor final class ValidationImageServer {
        private let listener: NWListener
        private var startup: CheckedContinuation<String, any Error>?
        private(set) var requests: [String] = []
        private let png = Data(
            base64Encoded:
                "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGNgyYuakm8OAAZ+AgfF2ZBMAAAAAElFTkSuQmCC"
        )!

        init() throws {
            let parameters = NWParameters.tcp
            parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
            listener = try NWListener(using: parameters)
        }

        func start() async throws -> String {
            listener.newConnectionHandler = { [weak self] connection in
                MainActor.assumeIsolated {
                    connection.start(queue: .main)
                    self?.receive(connection, prefix: Data())
                }
            }
            listener.stateUpdateHandler = { [weak self] state in
                MainActor.assumeIsolated {
                    guard let self, let pending = self.startup else { return }
                    switch state {
                    case .ready:
                        self.startup = nil
                        pending.resume(
                            returning: "http://127.0.0.1:\(self.listener.port!.rawValue)")
                    case .failed(let error):
                        self.startup = nil
                        pending.resume(throwing: error)
                    default: break
                    }
                }
            }
            return try await withCheckedThrowingContinuation { continuation in
                startup = continuation
                listener.start(queue: .main)
            }
        }

        func stop() { listener.cancel() }

        private func receive(_ connection: NWConnection, prefix: Data) {
            connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) {
                [weak self] chunk, _, complete, error in
                MainActor.assumeIsolated {
                    guard let self, let chunk, error == nil else {
                        connection.cancel()
                        return
                    }
                    let received = prefix + chunk
                    let header = String(decoding: received, as: UTF8.self)
                    guard header.contains("\r\n\r\n") else {
                        if complete || received.count > 8192 {
                            connection.cancel()
                        } else {
                            self.receive(connection, prefix: received)
                        }
                        return
                    }
                    guard let line = header.components(separatedBy: "\r\n").first else {
                        connection.cancel()
                        return
                    }
                    let parts = line.split(separator: " ")
                    guard parts.count == 3, parts[0] == "GET" else {
                        connection.cancel()
                        return
                    }
                    self.requests.append(String(parts[1]))
                    let response =
                        "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: \(self.png.count)\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
                    connection.send(
                        content: Data(response.utf8) + self.png,
                        completion: .contentProcessed { _ in connection.cancel() })
                }
            }
        }
    }
#endif
