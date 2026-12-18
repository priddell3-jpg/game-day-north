import XCTest
@testable import IsItOnData

/// Answers queued in order; records what each request sent.
final class FakeTransport: DataTransport, @unchecked Sendable {
    var answers: [(Int, Data, String?)]
    var sentTags: [String?] = []
    var urls: [URL] = []
    init(_ answers: [(Int, Data, String?)]) { self.answers = answers }

    func get(_ url: URL, ifNoneMatch: String?) async throws -> (status: Int, body: Data, etag: String?) {
        urls.append(url)
        sentTags.append(ifNoneMatch)
        guard !answers.isEmpty else { throw URLError(.notConnectedToInternet) }
        let a = answers.removeFirst()
        return (a.0, a.1, a.2)
    }
}

/// A clock the test moves by hand.
final class Clock: @unchecked Sendable {
    var date: Date
    init(_ date: Date) { self.date = date }
}

final class DataStoreTests: XCTestCase {
    var folder: URL!
    var sample: Data!
    var generated: Date!

    override func setUpWithError() throws {
        folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("IsItOnDataTests-\(UUID().uuidString)", isDirectory: true)
        let url = try XCTUnwrap(Bundle.module.url(forResource: "sample", withExtension: "json", subdirectory: "Fixtures"))
        sample = try Data(contentsOf: url)
        generated = try JSONDecoder().decode(DataFile.self, from: sample).generated
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: folder)
    }

    func store(_ t: FakeTransport, _ clock: Clock) -> DataStore {
        DataStore(transport: t, folder: folder, now: { clock.date })
    }

    func testFetchesOnlyTheAppDataURL() async throws {
        let t = FakeTransport([(200, sample, "\"abc\"")])
        _ = try await store(t, Clock(generated)).refresh()
        XCTAssertEqual(t.urls, [URL(string: "https://game-day-north.vercel.app/data.json")!])
    }

    func testSavesCopyAndTagThenSendsTagAnd304KeepsCopy() async throws {
        let clock = Clock(generated.addingTimeInterval(60))
        let t = FakeTransport([(200, sample, "W/\"v1\""), (304, Data(), nil)])
        let s = store(t, clock)
        let first = try await s.refresh()
        XCTAssertEqual(first, .updated)
        XCTAssertEqual(try Data(contentsOf: folder.appendingPathComponent("data.json")), sample)
        XCTAssertEqual(try String(contentsOf: folder.appendingPathComponent("data.etag"), encoding: .utf8), "W/\"v1\"")
        let second = try await s.refresh()
        XCTAssertEqual(second, .unchanged)
        XCTAssertEqual(t.sentTags, [nil, "W/\"v1\""])
        let fixtures = await s.current?.fixtures.count
        XCTAssertEqual(fixtures, 2)
    }

    func testA304ForATagNeverSentIsAnError() async {
        let s = store(FakeTransport([(304, Data(), nil)]), Clock(generated))
        do { _ = try await s.refresh(); XCTFail("expected an error") }
        catch { XCTAssertEqual(error as? DataStoreError, .http(304)) }
    }

    func testBrokenFileNeverReplacesTheLastGoodCopy() async throws {
        let empty = Data(#"{"generated":"2026-12-18T03:00:00Z","fixtures":[]}"#.utf8)
        let t = FakeTransport([(200, sample, "\"v1\""), (200, Data("<html>".utf8), nil),
                               (200, empty, "\"v3\""), (500, Data(), nil)])
        let s = store(t, Clock(generated))
        _ = try await s.refresh()
        for _ in 0..<3 {
            do { _ = try await s.refresh(); XCTFail("expected an error") } catch {}
        }
        XCTAssertEqual(try Data(contentsOf: folder.appendingPathComponent("data.json")), sample)
        XCTAssertEqual(try String(contentsOf: folder.appendingPathComponent("data.etag"), encoding: .utf8), "\"v1\"")
        let fixtures = await s.current?.fixtures.count
        XCTAssertEqual(fixtures, 2)
    }

    func testOversizeBodyIsRefused() {
        let big = Data(count: DataStore.maxBytes + 1)
        XCTAssertThrowsError(try DataStore.validate(big)) { XCTAssertEqual($0 as? DataStoreError, .tooLarge) }
    }

    func testMalformedTagIsNotSavedOrSent() async throws {
        let t = FakeTransport([(200, sample, "no-quotes"), (200, sample, nil)])
        let s = store(t, Clock(generated))
        _ = try await s.refresh()
        XCTAssertFalse(FileManager.default.fileExists(atPath: folder.appendingPathComponent("data.etag").path))
        _ = try await s.refresh()
        XCTAssertEqual(t.sentTags, [nil, nil])
    }

    func testSavedCopyLoadsOfflineAndTrustLastsTwelveHours() async throws {
        let clock = Clock(generated.addingTimeInterval(11 * 3600))
        _ = try await store(FakeTransport([(200, sample, nil)]), clock).refresh()
        let offline = store(FakeTransport([]), clock)
        let loaded = await offline.loadSaved()
        XCTAssertNotNil(loaded)
        let origin = await offline.origin
        XCTAssertEqual(origin, .saved)
        var trusted = await offline.isTrusted
        XCTAssertTrue(trusted)
        clock.date = generated.addingTimeInterval(12 * 3600)
        trusted = await offline.isTrusted
        XCTAssertFalse(trusted)
    }

    func testBundledCopyIsUsedOnlyWhenNothingIsSaved() async throws {
        let bundled = try XCTUnwrap(Bundle.module.url(forResource: "sample", withExtension: "json", subdirectory: "Fixtures"))
        let clock = Clock(generated)
        let fresh = DataStore(transport: FakeTransport([]), folder: folder, bundled: bundled, now: { clock.date })
        _ = await fresh.loadSaved()
        let origin = await fresh.origin
        XCTAssertEqual(origin, .bundled)
        // A bundled copy has no tag of its own, so the first fetch is whole.
        let t = FakeTransport([(200, sample, "\"v1\"")])
        let s = DataStore(transport: t, folder: folder, bundled: bundled, now: { clock.date })
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try Data("\"stale\"".utf8).write(to: folder.appendingPathComponent("data.etag"))
        _ = try await s.refresh()
        XCTAssertEqual(t.sentTags, [nil])
    }

    func testRefreshIsDueEveryFifteenMinutes() async throws {
        let clock = Clock(generated)
        let t = FakeTransport([(200, sample, "\"v1\""), (304, Data(), nil)])
        let s = store(t, clock)
        await s.refreshIfDue()
        clock.date = generated.addingTimeInterval(14 * 60)
        await s.refreshIfDue()
        XCTAssertEqual(t.urls.count, 1, "not due before 15 minutes")
        clock.date = generated.addingTimeInterval(15 * 60)
        await s.refreshIfDue()
        XCTAssertEqual(t.urls.count, 2)
    }

    func testFailedCheckWithNothingToShowRetriesAfterThirtySeconds() async {
        let clock = Clock(generated)
        let t = FakeTransport([])
        let s = store(t, clock)
        await s.refreshIfDue()
        await s.refreshIfDue()
        XCTAssertEqual(t.urls.count, 1, "an offline phone does not retry in a loop")
        clock.date = generated.addingTimeInterval(29)
        await s.refreshIfDue()
        XCTAssertEqual(t.urls.count, 1)
        clock.date = generated.addingTimeInterval(30)
        await s.refreshIfDue()
        XCTAssertEqual(t.urls.count, 2, "a first launch that missed tries again soon")
    }

    func testFailedCheckWithACopyInHandStillWaitsFifteenMinutes() async throws {
        let clock = Clock(generated)
        let t = FakeTransport([(200, sample, "\"v1\"")])
        let s = store(t, clock)
        await s.refreshIfDue()
        clock.date = generated.addingTimeInterval(15 * 60)
        await s.refreshIfDue()          // fails: nothing queued
        clock.date = generated.addingTimeInterval(16 * 60)
        await s.refreshIfDue()
        XCTAssertEqual(t.urls.count, 2, "one failed check, then the full wait")
    }

    func testAnOlderFileNeverReplacesANewerOne() async throws {
        let old = Data(#"{"generated":"2020-01-01T00:00:00Z","fixtures":[{"comp":"NHL","start":1,"home":{"name":"A"},"away":{"name":"B"}}]}"#.utf8)
        let t = FakeTransport([(200, sample, "\"v1\""), (200, old, "\"v0\"")])
        let s = store(t, Clock(generated))
        _ = try await s.refresh()
        let second = try await s.refresh()
        XCTAssertEqual(second, .unchanged)
        XCTAssertEqual(try Data(contentsOf: folder.appendingPathComponent("data.json")), sample)
        XCTAssertEqual(try String(contentsOf: folder.appendingPathComponent("data.etag"), encoding: .utf8), "\"v1\"")
        let count = await s.current?.fixtures.count
        XCTAssertEqual(count, 2)
    }

    func testAGoodDownloadIsShownEvenWhenItCannotBeSaved() async throws {
        // A plain file where the folder should be: every write fails.
        try Data("x".utf8).write(to: folder)
        let t = FakeTransport([(200, sample, "\"v1\"")])
        let s = store(t, Clock(generated))
        let result = try await s.refresh()
        XCTAssertEqual(result, .updated)
        let count = await s.current?.fixtures.count
        XCTAssertEqual(count, 2)
        let origin = await s.origin
        XCTAssertEqual(origin, .network)
    }

    func testTagRuleMatchesTheWebViewBuild() {
        XCTAssertTrue(DataStore.isValidTag("\"abc\""))
        XCTAssertTrue(DataStore.isValidTag("W/\"abc\""))
        XCTAssertFalse(DataStore.isValidTag("abc"))
        XCTAssertFalse(DataStore.isValidTag("\"\""))
        XCTAssertFalse(DataStore.isValidTag("\"a\nb\""))
        XCTAssertFalse(DataStore.isValidTag("\"" + String(repeating: "a", count: 201) + "\""))
    }
}
