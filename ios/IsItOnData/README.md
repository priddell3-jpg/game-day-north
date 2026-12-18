# IsItOnData

The data layer for the native iPhone screens (round 2 of the native plan).
No UI, no dependencies. It is not wired into the app target yet, so the
app that ships today is unchanged.

- `DataFile` reads data.json as the scheduled build publishes it.
- `Rights.watch(rule:)` / `DataFile.watch(_:)` turn the `rightsRule` the
  build stamped on each game into channels to draw. Expected channels are
  `isLikely` ("Likely"); a game with no rule is `isUnknown`, never a guess.
- `DataStore` fetches https://game-day-north.vercel.app/data.json with
  If-None-Match, keeps the last good copy in Library/GameDayNorth (the same
  files the web-view build uses, so testers keep their copy), refuses
  bodies over 8 MB or with no fixtures, trusts a copy for 12 hours, and
  refreshes at most every 15 minutes.

Run the tests: `cd ios/IsItOnData && swift test` (macOS or Linux). CI runs
them on every pull request.

To use it in the app later: in Xcode, File > Add Package Dependencies >
Add Local, pick this folder, and add `IsItOnData` to the App target. The
bundle ID stays com.priddell.gamedaynorth.
