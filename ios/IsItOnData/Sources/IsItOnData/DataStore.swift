import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// One conditional GET. Kept behind a protocol so tests can answer with
/// a 200, a 304 or a broken file without touching the network.
public protocol DataTransport: Sendable {
    /// GET `url`, sending `ifNoneMatch` when given. Returns the status,
    /// the body (empty for a 304) and the response's ETag, if any.
    func get(_ url: URL, ifNoneMatch: String?) async throws -> (status: Int, body: Data, etag: String?)
}

/// Refuses every redirect, so the one allowed host cannot hand the request
/// to another: the 3xx itself comes back and is treated as an error.
final class RefuseRedirects: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

public struct URLSessionTransport: DataTransport {
    private static let session = URLSession(configuration: .ephemeral,
                                            delegate: RefuseRedirects(), delegateQueue: nil)

    public init() {}

    public func get(_ url: URL, ifNoneMatch: String?) async throws -> (status: Int, body: Data, etag: String?) {
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let tag = ifNoneMatch { request.setValue(tag, forHTTPHeaderField: "If-None-Match") }
        let (body, response) = try await URLSessionTransport.session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw DataStoreError.badResponse }
        // Belt and braces: the answer must come from the host that was asked.
        guard http.url?.host == url.host else { throw DataStoreError.blockedHost }
        return (http.statusCode, body, http.value(forHTTPHeaderField: "ETag"))
    }
}

public enum DataStoreError: Error, Equatable {
    case blockedHost
    case badResponse
    case http(Int)
    case tooLarge
    case invalid(String)
}

/// Where the schedule came from, so a screen can say "saved copy" honestly.
public enum DataOrigin: Equatable, Sendable {
    case network, saved, bundled
}

/// Reads data.json, keeps the last good copy, and refreshes it.
///
/// The rules match the web-view build (src/native-bridge.js) so the two
/// apps agree and a tester upgrading keeps their saved copy:
/// - only https://game-day-north.vercel.app/data.json is fetched, and a
///   redirect to anywhere else is refused;
/// - a body over 8 MB is refused;
/// - the saved copy lives at Library/GameDayNorth/data.json, its ETag
///   beside it in data.etag, and the tag is written after the file;
/// - a 304 is only accepted for a tag that was sent;
/// - a file that does not decode, or has no fixtures, never replaces
///   the last good copy;
/// - a file generated before the copy in hand never replaces it;
/// - a copy that cannot be written to disk is still shown;
/// - a copy is trusted for 12 hours after it was generated, and a
///   refresh is due 15 minutes after the last check (30 seconds while
///   there is no copy at all, so a first launch that missed recovers).
public actor DataStore {
    public static let dataURL = URL(string: "https://game-day-north.vercel.app/data.json")!
    public static let maxBytes = 8 * 1024 * 1024
    public static let trustWindow: TimeInterval = 12 * 60 * 60
    public static let refreshInterval: TimeInterval = 15 * 60
    /// The wait between checks while there is nothing to show at all.
    public static let emptyRetryInterval: TimeInterval = 30

    public private(set) var current: DataFile?
    public private(set) var origin: DataOrigin?
    public private(set) var lastCheck: Date?

    private let transport: DataTransport
    private let folder: URL
    private let bundled: URL?
    private let now: @Sendable () -> Date

    /// - Parameters:
    ///   - folder: defaults to Library/GameDayNorth, the web-view build's folder.
    ///   - bundled: a data.json shipped in the app, used only when nothing is saved.
    public init(transport: DataTransport = URLSessionTransport(),
                folder: URL? = nil,
                bundled: URL? = nil,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.transport = transport
        self.folder = folder ?? DataStore.defaultFolder()
        self.bundled = bundled
        self.now = now
    }

    static func defaultFolder() -> URL {
        let library = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return library.appendingPathComponent("GameDayNorth", isDirectory: true)
    }

    var fileURL: URL { folder.appendingPathComponent("data.json") }
    var tagURL: URL { folder.appendingPathComponent("data.etag") }

    // MARK: Reading

    /// Checks a body and decodes it. Throws rather than return a file the
    /// screens could not use.
    public static func validate(_ body: Data) throws -> DataFile {
        guard body.count <= maxBytes else { throw DataStoreError.tooLarge }
        let file: DataFile
        do {
            file = try JSONDecoder().decode(DataFile.self, from: body)
        } catch {
            throw DataStoreError.invalid("does not decode: \(error)")
        }
        guard !file.fixtures.isEmpty else { throw DataStoreError.invalid("no fixtures") }
        return file
    }

    /// Loads the saved copy, or the bundled one if nothing usable is saved.
    /// Never touches the network.
    @discardableResult
    public func loadSaved() -> DataFile? {
        if let body = try? Data(contentsOf: fileURL), let file = try? DataStore.validate(body) {
            current = file
            origin = .saved
            return file
        }
        if let url = bundled, let body = try? Data(contentsOf: url), let file = try? DataStore.validate(body) {
            current = file
            origin = .bundled
            return file
        }
        return nil
    }

    /// True while the copy in hand is under 12 hours old.
    public var isTrusted: Bool {
        guard let file = current else { return false }
        let age = now().timeIntervalSince(file.generated)
        return age < DataStore.trustWindow
    }

    /// True when nothing has been checked yet or 15 minutes have passed.
    /// With no copy in hand the wait is 30 seconds: a new install whose
    /// one fetch failed must not show an empty screen for a quarter hour.
    public var refreshDue: Bool {
        guard let last = lastCheck else { return true }
        let wait = current == nil ? DataStore.emptyRetryInterval : DataStore.refreshInterval
        return now().timeIntervalSince(last) >= wait
    }

    // MARK: Refreshing

    public enum RefreshResult: Equatable, Sendable {
        case updated, unchanged
    }

    /// One conditional fetch. On any error the copy in hand is kept.
    @discardableResult
    public func refresh() async throws -> RefreshResult {
        let url = DataStore.dataURL
        guard url.scheme == "https", url.host == "game-day-north.vercel.app" else {
            throw DataStoreError.blockedHost
        }
        if current == nil { loadSaved() }
        // Only send the tag when the file it describes is the one in hand.
        let tag = origin == .saved || origin == .network ? readTag() : nil
        lastCheck = now()
        let (status, body, etag) = try await transport.get(url, ifNoneMatch: tag)
        if status == 304 {
            guard tag != nil else { throw DataStoreError.http(304) }
            return .unchanged
        }
        guard (200..<300).contains(status) else { throw DataStoreError.http(status) }
        let file = try DataStore.validate(body)
        // Two refreshes can overlap (the actor is re-entered at the await
        // above), and the slower one may carry an older edge copy. Never go
        // backwards, in memory or on disk.
        if let held = current, file.generated < held.generated { return .unchanged }
        // Show it first, save it second: a full disk must not throw away a
        // good download. The tag on disk then still describes the older
        // saved file, so the next check simply fetches whole again.
        current = file
        origin = .network
        try? save(body, etag: etag)
        return .updated
    }

    /// Refreshes only when 15 minutes have passed. Errors are swallowed:
    /// the screen keeps the last good copy and says how old it is.
    public func refreshIfDue() async {
        guard refreshDue else { return }
        _ = try? await refresh()
    }

    // MARK: Saved copy

    static func isValidTag(_ tag: String) -> Bool {
        tag.range(of: #"^(W/)?"[^"\r\n]{1,200}"$"#, options: .regularExpression) != nil
    }

    func readTag() -> String? {
        guard let raw = try? String(contentsOf: tagURL, encoding: .utf8) else { return nil }
        let tag = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return DataStore.isValidTag(tag) ? tag : nil
    }

    func save(_ body: Data, etag: String?) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try body.write(to: fileURL, options: .atomic)
        // The tag goes after the file, never before: a copy without a tag
        // is fetched whole next time, which is the safe direction.
        if let tag = etag, DataStore.isValidTag(tag) {
            try Data(tag.utf8).write(to: tagURL, options: .atomic)
        } else {
            try? FileManager.default.removeItem(at: tagURL)
        }
    }
}
