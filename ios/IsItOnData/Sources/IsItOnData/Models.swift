import Foundation

/// data.json as the scheduled build publishes it (scripts/fetch-data.mjs).
///
/// Only the parts the native screens read are modelled. Every field the
/// build may leave out is optional, and keys this type does not name are
/// ignored, so a newer file never stops an older app from reading it.
public struct DataFile: Decodable, Equatable, Sendable {
    /// When the build ran. The app trusts a file for 12 hours after this.
    public let generated: Date
    public let fixtures: [Fixture]
    public let rugby: [RugbyMatch]
    public let tennis: TennisBlock?
    public let rights: Rights?

    enum CodingKeys: String, CodingKey { case generated, fixtures, rugby, tennis, rights }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let stamp = try c.decode(String.self, forKey: .generated)
        guard let date = DataFile.parseStamp(stamp) else {
            throw DecodingError.dataCorruptedError(forKey: .generated, in: c,
                debugDescription: "generated is not an ISO 8601 time: \(stamp)")
        }
        generated = date
        fixtures = try c.decode([Fixture].self, forKey: .fixtures)
        rugby = try c.decodeIfPresent([RugbyMatch].self, forKey: .rugby) ?? []
        tennis = try c.decodeIfPresent(TennisBlock.self, forKey: .tennis)
        rights = try c.decodeIfPresent(Rights.self, forKey: .rights)
    }

    /// "2026-12-17T22:15:46.150Z", with or without the milliseconds.
    static func parseStamp(_ s: String) -> Date? {
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = withFraction.date(from: s) { return d }
        return ISO8601DateFormatter().date(from: s)
    }
}

/// Milliseconds since 1970, as every time in data.json is written.
extension Date {
    init(milliseconds ms: Double) { self.init(timeIntervalSince1970: ms / 1000) }
}

public struct Side: Decodable, Equatable, Sendable {
    public let id: String?
    public let name: String
    public let abbr: String?
    public let color: String?
}

public struct Venue: Decodable, Equatable, Sendable {
    public let name: String?
    public let city: String?
}

/// A team-sport game: NHL, NBA, NFL, MLB, MLS, the European leagues,
/// national teams.
public struct Fixture: Decodable, Equatable, Sendable {
    public let eid: String?
    public let comp: String
    public let start: Date
    public let home: Side
    public let away: Side
    /// "scheduled", "in", "final", ... as the build wrote it.
    public let status: String?
    public let label: String?
    /// [home, away], present once a game has a score.
    public let score: [Int]?
    public let venue: Venue?
    /// Index into `rights.rules` of the rule that carries this game, or -1
    /// when none does. Absent in files built before 18 Dec 2026.
    public let rightsRule: Int?

    enum CodingKeys: String, CodingKey {
        case eid, comp, start, home, away, status, label, score, venue, rightsRule
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        eid = try c.decodeIfPresent(String.self, forKey: .eid)
        comp = try c.decode(String.self, forKey: .comp)
        start = Date(milliseconds: try c.decode(Double.self, forKey: .start))
        home = try c.decode(Side.self, forKey: .home)
        away = try c.decode(Side.self, forKey: .away)
        status = try c.decodeIfPresent(String.self, forKey: .status)
        label = try c.decodeIfPresent(String.self, forKey: .label)
        score = try c.decodeIfPresent([Int].self, forKey: .score)
        venue = try c.decodeIfPresent(Venue.self, forKey: .venue)
        rightsRule = try c.decodeIfPresent(Int.self, forKey: .rightsRule)
    }
}

public struct RugbySide: Decodable, Equatable, Sendable {
    public let slug: String?
    public let name: String
    public let abbr: String?
    public let tbd: Bool?
}

public struct RugbyMatch: Decodable, Equatable, Sendable {
    public let ids: [String]
    public let comp: String
    public let start: Date
    public let timeTBD: Bool
    public let home: RugbySide
    public let away: RugbySide
    public let status: String?
    public let score: [Int]?
    public let rightsRule: Int?

    enum CodingKeys: String, CodingKey { case ids, comp, start, timeTBD, home, away, status, score, rightsRule }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        ids = try c.decodeIfPresent([String].self, forKey: .ids) ?? []
        comp = try c.decode(String.self, forKey: .comp)
        start = Date(milliseconds: try c.decode(Double.self, forKey: .start))
        timeTBD = try c.decodeIfPresent(Bool.self, forKey: .timeTBD) ?? false
        home = try c.decode(RugbySide.self, forKey: .home)
        away = try c.decode(RugbySide.self, forKey: .away)
        status = try c.decodeIfPresent(String.self, forKey: .status)
        score = try c.decodeIfPresent([Int].self, forKey: .score)
        rightsRule = try c.decodeIfPresent(Int.self, forKey: .rightsRule)
    }
}

public struct TennisBlock: Decodable, Equatable, Sendable {
    public let matches: [TennisMatch]
}

public struct TennisMatch: Decodable, Equatable, Sendable {
    public let id: String
    public let tour: String
    public let tid: String?
    public let start: Date
    public let status: String?
    public let rightsRule: Int?

    enum CodingKeys: String, CodingKey { case id, tour, tid, start, status, rightsRule }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        tour = try c.decode(String.self, forKey: .tour)
        tid = try c.decodeIfPresent(String.self, forKey: .tid)
        start = Date(milliseconds: try c.decode(Double.self, forKey: .start))
        status = try c.decodeIfPresent(String.self, forKey: .status)
        rightsRule = try c.decodeIfPresent(Int.self, forKey: .rightsRule)
    }
}
