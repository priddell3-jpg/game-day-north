import XCTest
@testable import IsItOnData

/// Known answers. sample.json is a frozen slice of the real data.json
/// from the 18 Dec 2026 02:04 UTC build: two NHL games, one Six Nations
/// match, one WTA match and the full rights table, unedited. The answers
/// below are what the web page shows for the same games.
final class ChannelTests: XCTestCase {
    static func sample() throws -> DataFile {
        let url = Bundle.module.url(forResource: "sample", withExtension: "json", subdirectory: "Fixtures")!
        return try JSONDecoder().decode(DataFile.self, from: Data(contentsOf: url))
    }

    func testOilersAtSabresIsLikelySportsnetWest() throws {
        let file = try Self.sample()
        let game = try XCTUnwrap(file.fixtures.first { $0.eid == "401892894" })
        XCTAssertEqual(game.away.name, "Edmonton Oilers")
        XCTAssertEqual(game.home.name, "Buffalo Sabres")
        XCTAssertEqual(game.score, [1, 3])
        XCTAssertEqual(game.start, Date(timeIntervalSince1970: 1_796_947_200))
        let watch = try XCTUnwrap(file.watch(game))
        XCTAssertEqual(watch.channels.map(\.name), ["Sportsnet West", "Sportsnet+"])
        XCTAssertEqual(watch.confidence, .expected)
        XCTAssertTrue(watch.channels.allSatisfy(\.isLikely))
        XCTAssertEqual(watch.channels.first?.service, "sportsnet")
        XCTAssertEqual(watch.source?.label, "Rogers / Prime Video")
    }

    func testDucksAtCanadiensIsConfirmedTSN5AndRDS() throws {
        let file = try Self.sample()
        let game = try XCTUnwrap(file.fixtures.first { $0.eid == "401892895" })
        let watch = try XCTUnwrap(file.watch(game))
        XCTAssertEqual(watch.channels.map(\.name), ["TSN5", "RDS", "TSN+"])
        XCTAssertEqual(watch.confidence, .confirmed)
        XCTAssertFalse(watch.channels.contains(where: \.isLikely))
        XCTAssertEqual(watch.channels.map(\.kind), ["tv", "tv", "stream"])
    }

    func testRugbyAndTennisResolveThroughTheSameTable() throws {
        let file = try Self.sample()
        let rugby = try XCTUnwrap(file.rugby.first)
        XCTAssertEqual(rugby.comp, "RU6N")
        XCTAssertEqual(file.watch(rugby)?.channels.map(\.name), ["Premier Sports"])
        let tennis = try XCTUnwrap(file.tennis?.matches.first)
        // WTA carriage in Canada is not confirmed: no channel is named.
        XCTAssertEqual(file.watch(tennis)?.isUnknown, true)
    }

    func testNoRuleIsShownAsUnknownNotGuessed() throws {
        let rights = try XCTUnwrap(try Self.sample().rights)
        let none = try XCTUnwrap(rights.watch(rule: -1))
        XCTAssertTrue(none.isUnknown)
        XCTAssertEqual(none.confidence, .unknown)
        XCTAssertEqual(none.source?.label, "No Canadian rights holder found")
        XCTAssertNil(rights.watch(rule: nil), "a file older than the field")
        XCTAssertNil(rights.watch(rule: rights.rules.count), "an index past the table")
        XCTAssertNil(rights.watch(rule: -2))
    }

    func testUnknownConfidenceWordNeverReadsAsConfirmed() throws {
        let json = #"{"comp":"X","carriers":[{"name":"A","kind":"tv","confidence":"probably"}],"confidence":"rumoured","note":"","src":"none"}"#
        let rule = try JSONDecoder().decode(Rights.Rule.self, from: Data(json.utf8))
        XCTAssertEqual(rule.confidence, .unknown)
        XCTAssertEqual(rule.carriers.first?.confidence, .unknown)
    }

    /// The live file in the repo, whatever day it was built: it decodes,
    /// and every game's rule index points into its own table.
    func testRepoDataJsonDecodesAndEveryIndexFits() throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("data.json")
        guard FileManager.default.fileExists(atPath: url.path) else {
            throw XCTSkip("data.json not found beside the package")
        }
        let file = try DataStore.validate(Data(contentsOf: url))
        XCTAssertFalse(file.fixtures.isEmpty)
        // The build publishes without the rights table, or without the
        // indices, when a rights edit or the lookup fails ("never fatal",
        // scripts/fetch-data.mjs). That is a state the app handles, so it
        // must not fail this job on every later pull request.
        guard let rights = file.rights else {
            throw XCTSkip("this data.json carries no rights table")
        }
        let rules = rights.rules.count
        let indices = file.fixtures.map(\.rightsRule) + file.rugby.map(\.rightsRule)
            + (file.tennis?.matches.map(\.rightsRule) ?? [])
        for case let i? in indices {
            XCTAssertTrue(i == -1 || (0..<rules).contains(i), "index \(i) outside \(rules) rules")
        }
    }

    func testOneBadRowOrBlockNeverCostsTheWholeFile() throws {
        let json = #"""
        {"generated":"2026-12-18T03:00:00Z",
         "fixtures":[
           {"comp":"NHL","start":1797562800000,"home":{"name":"A"},"away":{"name":"B"}},
           {"comp":"NHL","start":"tonight","home":{"name":"A"},"away":{"name":"B"}},
           null,
           {"comp":"NBA","start":1797562800000,"home":{"name":"C"},"away":{"name":null}},
           {"comp":"NBA","start":1797566400000,"home":{"name":"C"},"away":{"name":"D"}}],
         "rugby":"none",
         "tennis":{"matches":[{"id":"1","tour":"atp","start":1797562800000},{"id":2}]},
         "rights":{"schema":"two"}}
        """#
        let file = try DataStore.validate(Data(json.utf8))
        XCTAssertEqual(file.fixtures.map(\.comp), ["NHL", "NBA"])
        XCTAssertEqual(file.rugby.count, 0)
        XCTAssertEqual(file.tennis?.matches.map(\.id), ["1"])
        XCTAssertNil(file.rights, "an unreadable rights table is absent, never half-read")
    }

    func testACarrierOfUnknownConfidenceIsNotNamed() throws {
        let json = #"""
        {"schema":1,"checked":"2026-12-18","services":{},"carrierService":{},"sources":{},
         "rules":[{"comp":"X","carriers":[{"name":"A","kind":"tv","confidence":"probable"},
                                          {"name":"B","kind":"tv","confidence":"expected"},
                                          {"name":"C","kind":"tv","confidence":"confirmed"}],
                   "confidence":"expected","note":"","src":"none"},
                  {"comp":"Y","carriers":[{"name":"A","kind":"tv"}],"confidence":"unknown","note":"","src":"none"}]}
        """#
        let rights = try JSONDecoder().decode(Rights.self, from: Data(json.utf8))
        let watch = try XCTUnwrap(rights.watch(rule: 0))
        XCTAssertEqual(watch.channels.map(\.name), ["B", "C"])
        XCTAssertEqual(watch.channels.map(\.isConfirmed), [false, true])
        XCTAssertEqual(watch.channels.map(\.isLikely), [true, false])
        XCTAssertEqual(try XCTUnwrap(rights.watch(rule: 1)).isUnknown, true)
    }
}
