import Foundation

/// The Canadian rights table carried in data.json (data/rights.json,
/// comments stripped). The app never evaluates its rules: the build has
/// already picked the rule for each game and written its index on the
/// game as `rightsRule`. This only looks that rule up.
public struct Rights: Decodable, Equatable, Sendable {
    public let schema: Int
    public let checked: String
    public let services: [String: Service]
    /// Carrier name to service id: "Sportsnet West" -> "sportsnet".
    public let carrierService: [String: String]
    public let sources: [String: Source]
    public let rules: [Rule]

    public struct Service: Decodable, Equatable, Sendable {
        public let label: String
        public let kind: String
    }

    public struct Source: Decodable, Equatable, Sendable {
        public let label: String
        public let url: String
    }

    public struct Carrier: Decodable, Equatable, Sendable {
        public let name: String
        /// "tv" or "stream".
        public let kind: String
        /// Set where one carrier is surer than its rule (MLS Season Pass is
        /// confirmed, TSN's simulcast only expected).
        public let confidence: Confidence?
    }

    public struct Rule: Decodable, Equatable, Sendable {
        public let comp: String
        public let carriers: [Carrier]
        public let confidence: Confidence
        public let note: String
        public let src: String
        public let checked: String?
    }
}

/// How sure the rights table is. Anything this build does not know reads
/// as unknown, never as confirmed.
public enum Confidence: String, Decodable, Equatable, Sendable {
    case confirmed, expected, unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = Confidence(rawValue: raw) ?? .unknown
    }
}

/// Where to watch one game, ready to draw.
public struct Watch: Equatable, Sendable {
    public struct Channel: Equatable, Sendable {
        public let name: String
        public let kind: String
        public let confidence: Confidence
        /// The service a viewer subscribes to for it ("sportsnet"), if known.
        public let service: String?
        /// Shown as "Likely": named by the rights deal, not by a listing
        /// for this game.
        public var isLikely: Bool { confidence == .expected }
        /// The only case a screen may draw with no qualifier. Ask this, not
        /// `!isLikely`: anything that is not confirmed is not confirmed.
        public var isConfirmed: Bool { confidence == .confirmed }
    }

    public let channels: [Channel]
    public let confidence: Confidence
    public let note: String
    public let source: Rights.Source?
    public let checked: String

    /// No channel to name: shown as "Channel not confirmed", never blank
    /// and never a guess.
    public var isUnknown: Bool { channels.isEmpty }
}

extension Rights {
    /// The channels for a game, from the rule index the build wrote on it.
    /// nil when the game carries no index (a file older than the field) or
    /// an index that does not fit this table, which a reader must show as
    /// not confirmed rather than guess at.
    public func watch(rule index: Int?) -> Watch? {
        guard let index else { return nil }
        if index == -1 {
            return Watch(channels: [], confidence: .unknown, note: "No rule matched",
                         source: sources["none"], checked: checked)
        }
        guard rules.indices.contains(index) else { return nil }
        let rule = rules[index]
        // A carrier whose confidence is unknown (including any word this
        // build does not know) is not named at all, as on the web page:
        // "unknown stays unknown even when a row lists a name beside it".
        // Left in, it would be neither confirmed nor "Likely" and a screen
        // checking only `isLikely` would draw it as certain.
        let channels = rule.carriers.map {
            Watch.Channel(name: $0.name, kind: $0.kind,
                          confidence: $0.confidence ?? rule.confidence,
                          service: carrierService[$0.name])
        }.filter { $0.confidence != .unknown }
        return Watch(channels: channels, confidence: rule.confidence, note: rule.note,
                     source: sources[rule.src], checked: rule.checked ?? checked)
    }
}

extension DataFile {
    public func watch(_ fixture: Fixture) -> Watch? { rights?.watch(rule: fixture.rightsRule) }
    public func watch(_ match: RugbyMatch) -> Watch? { rights?.watch(rule: match.rightsRule) }
    public func watch(_ match: TennisMatch) -> Watch? { rights?.watch(rule: match.rightsRule) }
}
