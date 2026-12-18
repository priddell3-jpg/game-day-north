// swift-tools-version:5.9
//
// The data layer for the native iPhone screens: reads data.json, keeps
// the last good copy, refreshes it on a schedule and answers which
// channel a game is on. No UI and no dependencies, so it builds and is
// tested on Linux in CI as well as in Xcode.
import PackageDescription

let package = Package(
    name: "IsItOnData",
    platforms: [.iOS(.v15), .macOS(.v12)],
    products: [
        .library(name: "IsItOnData", targets: ["IsItOnData"])
    ],
    targets: [
        .target(name: "IsItOnData"),
        .testTarget(name: "IsItOnDataTests", dependencies: ["IsItOnData"],
                    resources: [.copy("Fixtures")])
    ]
)
