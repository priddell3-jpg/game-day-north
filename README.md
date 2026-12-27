# Is It On?

Is It On? was called Game Day North until November 2026. Some identifiers keep the old name on purpose, so existing installs keep their settings and saved games: the bundle ID (`com.priddell.gamedaynorth`), the `gdn.*` storage keys, the iOS cache folder, the repository name and the `game-day-north` web address.

A single-page tracker for which of your teams are playing, and **which Canadian service each game is actually on**.

Schedules are easy to find. "Where is this on, in Canada?" is not — no sports API publishes Canadian broadcast rights, and the deals change between seasons. This page treats that as the hard problem and is honest about how much it knows.

## What it does

- **Multiple teams at once**, across NHL, NBA, NFL, MLB, MLS, the Premier League and UEFA club competitions
- **Men's international rugby union** as a single follow — the Six Nations, the Nations Championship, the Pacific Nations Cup, test matches and Lions Tests, with nations you can star
- **Tennis as a sport** — switch on ATP or WTA and see what is being played, narrowed to a tournament if you want, with set scores, round and court, and players you can star
- **Where to watch** per game — Sportsnet, TSN, Prime Video, Fubo, DAZN, Apple TV, RDS, TVA Sports, CTV, MLB.TV, NBA League Pass, Premier Sports
- **Coverage check** — mark the services you subscribe to under **My services** in the header, and every game is flagged *You have it* or *Needs DAZN*
- **Scores with a global on/off switch**, spoiler-safe: a hidden game still shows that it's live and where it's carried, with a per-game reveal
- **In the Race** — a collapsed strip under recent results: where your club sits against the line that decides its season, opening into the places either side of it
- **Agenda by day and a month calendar**, league-coloured
- **Honest unknowns** — `Time TBC` with the date it gets confirmed, `Opponent TBD` with the draw date, `Carrier TBC` where no Canadian rights holder could be verified, and no location at all where the source states none

Everything is per-viewer: teams, services and the score toggle live in `localStorage`, so two people on the same link keep their own boards.

## Competitions, not leagues

Broadcast rights attach to a **competition**, not a team. Liverpool in one season plays the Premier League (Fubo), the Champions League (DAZN), the League Cup (DAZN) and the FA Cup (no confirmed Canadian carrier). Modelling carriage per league gets that wrong, so the rights table is an ordered list of rules keyed on competition, stage and matchday, first match wins.

**The table is data, in `data/rights.json`, and it reaches installed apps without a new build.** `build.js` inlines the file into the page, so every build of the website and the iOS app carries a copy, and `scripts/fetch-data.mjs` copies it into `data.json` under `rights`. The page adopts that copy on load (`adoptRights`) unless the copy it was built with is newer, judged by the newest `checked` date in each. A rights fix is therefore one edit to one file: merge it and the refresh job, which runs on any push touching `data/rights.json`, publishes it to the website and to every iPhone on their next data refresh, with no App Store review.

**Each game in `data.json` also says which rule carries it.** The build runs the page's own rights engine (`compileRights` and `resolveRights`, read out of `src/page.html` by `scripts/lib/page-code.mjs`) over every fixture, rugby match and tennis match, and writes `rightsRule`: the index of the matching row in the same file's `rights.rules`, or -1 when no rule covers the game. A reader with no rules engine of its own, such as a native iPhone app, looks the row up for its carriers, confidence, note and source. The index and the rules ship together in one file, so they cannot disagree. The page still works the answer out itself, with the same code, because it also shows games that never passed through `data.json`; `tests/channels.test.mjs` checks that page and build agree on every game in the committed file. `counts.rightsUncovered` lists games no rule covers, by competition. Cycling stages are not stamped yet: their rows are built in the page from the race calendar.

A rule's conditions are plain fields — `teams`, `day` (the Eastern listing date), `dow`, `hourFrom`, `stage`, `tournamentIs`, `tournamentHas`, `major` — listed at the top of the file. Nothing downloaded is ever run: the page turns those fields into tests with its own code. A rule using a condition an older app does not know is skipped by that app rather than half-applied, so adding a condition can never make an old build match more games than the rule meant. The file is checked strictly by `scripts/lib/rights.cjs` in the tests, in `build.js` (which refuses to build) and in the data job (which refuses to publish it and carries the previous copy instead, naming the problems in its log and in `counts.rightsProblems`). Set a per-row `checked` on the rows you verify and leave the top-level date alone. Never rename a service id: viewers' service choices are stored by id.

Every row carries a confidence level and a source:

| Level | Meaning |
| --- | --- |
| `confirmed` | Backed by a primary announcement — a league or broadcaster press release |
| `expected` | Derived from a known pattern (regional rights, national windows) but not individually confirmed |
| `unknown` | No Canadian rights holder found. Shown as `Carrier TBC` rather than guessed |

When sources disagree, the primary release wins and the disagreement goes in the row's note. There is a live example in the table: an aggregator lists DAZN Canada for Premier League fixtures while Fubo's own release says exclusive.

## A national team is followed like a club

Men's national teams are teams in the manifest, modelled exactly as clubs are. Canada plays friendlies and the Concacaf Nations League the way Liverpool plays the Premier League and the Champions League: follow the nation, and its matches arrive from every competition it enters, each resolving its own carrier.

| Competition | ESPN feed | Canadian carriage |
| --- | --- | --- |
| International friendlies (`INTF`) | `soccer/fifa.friendly` | TSN for Canada's listed matches; unknown otherwise |
| UEFA Nations League 2026-27 (`UNL`) | `soccer/uefa.nations` | DAZN, per UEFA's own where-to-watch listing |
| Concacaf Nations League 2026-27 (`CNL`) | `soccer/concacaf.nations.league` | unknown — none verified |

**Only a followed nation's matches reach the board.** The friendlies feed is the whole world's: eight matches on 3 October 2026, from Kolkata to Glendale, of which Canada's is one. The build keeps a fixture when either side is in the manifest and the page keeps it when either side is followed, which are the same two filters every club goes through. There is no "all internationals" switch and following a nation never widens to the day's slate.

**Ninety-six nations are followable**, seeded by `scripts/seed-nations.mjs` from ESPN's team lists for the two Nations Leagues, plus Canada, the United States and Mexico — which ESPN's Concacaf list omits — and Argentina and Brazil. Twelve are flagged `featured` in `data/teams.json` and are the chips shown before anyone searches; the other eighty-four are behind the search box, as the clubs of a big league are. An id is `nt-` and the nation's code (`nt-can`), so no nation can collide with a club.

**Name drift is caught from both sides.** The build's existing warning lists followable teams that matched no fixture, which for a nation between international windows is mostly noise. So the two Nations League feeds are also checked the other way round: the manifest holds each competition's whole entry list, so a side in either feed that resolves to no nation is a name that changed, and it is logged and written to `counts.unknownNations` the first time the feed says it. The fix is an alias on that nation in `data/teams.json`. The friendlies feed is not checked this way, because Peru not being followable is a fact about the roster rather than a failed match.

**These competitions are exempt from the vanished-competition floor.** A league that had a hundred fixtures and now has none is a failed request. An international competition that had fifty and now has none is the week after a window: the UEFA Nations League league phase ends on 19 November 2026 and its next match is in March. Left in, the floor would have refused to write `data.json` at all on about 27 November, and every other sport would have stopped updating. A request that fails outright is still fatal for these competitions, as for any other.

### Canada's matches, and what TSN actually listed

Friendlies are sold match by match, so there is no competition-wide deal to read. What exists is TSN's published fall lineup, which names three Canada matches with channels. Those are `confirmed` on the channels named — 3 October against Peru on TSN4/5, 6 October at the United States on TSN1. A Canada match the lineup does not name resolves to TSN as `expected`, because the article is a lineup and not a rights announcement; inside five days an expectation is no longer offered as somewhere to watch, like any other. The rule keys on the **Eastern** date, since that is what a listing states: Canada at the United States kicks off at 00:00 UTC on the 7th.

### Two statements of one kickoff

ESPN's feed is the live source and its kickoff is the one shown. A broadcaster's listing is a second, independent statement of the same kickoff, held in `LISTED_KICKOFFS` in `scripts/lib/nations.mjs`. Where the two differ by more than two minutes the fixture carries the listing's reading as `altStart` with the source named in `altSource` — rugby's fields, for the same reason — the row prints both under "Kick-off disputed", and `counts.disputedKickoffs` counts them. Nothing is silently preferred.

Checked against the raw feed on 29 Sep 2026, the two **agree**: ESPN says `2026-10-03T18:00Z` for Peru at Canada and TSN says 2 p.m. ET; ESPN says `2026-10-07T00:00Z` for Canada at the United States and TSN says 8 p.m. ET on the 6th. The table stays because agreement on the day it was checked is not agreement on the day of the match.

### Not built yet

- **World Cup qualifying** (`fifa.worldq.*`) starts in 2027. It is a row in `COMPS`, a path in both `PATHS` tables and a rights rule when it begins; until then each feed would cost a request a day to be told there is nothing.
- **Women's national teams.** ESPN's `soccer/fifa.friendly.w` carries Canada v Denmark on 9 and 12 October, and TSN lists both (TSN5, TSN4/5). It is not a small addition: the build matches a feed name to a team **globally**, so "Canada" in the women's feed would resolve to the men's `nt-can` and put a women's match on a men's follower's board. It needs the matcher and the manifest's name-collision check scoped by competition first.

## Rugby is followed by competition, not by team

Every other sport here starts from "which teams do you follow". International
rugby does not: there are ten or so relevant nations, they play in windows a
few weeks long, and the question is *what internationals are on*, not *when
does my team play*. So rugby is one switch — **Men's International Rugby** —
and turning it on shows every supported fixture.

Nations can be **starred**, which marks them and nothing else. Starring
Ireland does not hide New Zealand v South Africa. That is the whole point of
the separation, and it is why the star set lives apart from the team
selection: it is also where per-nation notifications will read from when
they exist.

Rugby is **off unless you ask for it**. It is not in the default set, no
existing link or stored preference can turn it on, and with it off the page
makes no rugby request of any kind.

### What is in scope

Senior men's fifteen-a-side international rugby union: the Men's Six
Nations, the Nations Championship, the World Rugby Nations Cup, the Pacific
Nations Cup, The Rugby Championship and the Rugby World Cup when they are
scheduled, official test matches, and British & Irish Lions **Tests**.

Not in scope, and actively filtered out: club and domestic rugby, women's
rugby, sevens, rugby league, U20 and age-grade, and uncapped or invitational
XV fixtures.

That filtering is harder than it sounds, because **neither source flags
it**. ESPN's British and Irish Lions league carries ten fixtures of which
four are Tests; the other six are Super Rugby clubs and two invitational
sides, filed under the same competition with nothing to tell them apart.
World Rugby's "Rugby's Greatest Rivalry" is the same shape. So a fixture is
a test only when **both sides resolve in a registry of test-playing
nations** — and a name that is neither a nation nor a recognised non-test
side is reported loudly rather than dropped, because that is how a feed
renaming a country gets noticed.

Two traps worth naming, both real:

- **"Lions" is a South African franchise.** The Johannesburg Lions play New
  Zealand three days after the actual Test, in the same feed. The touring
  side is matched on its full name and never on the word alone.
- **"Argentina XV" is not Argentina.** Uncapped XV sides appear in the
  men's international bucket, so no suffix-trimming rule may ever be applied
  to a rugby name — the club-name helper elsewhere in this repo would turn
  one straight into the other.

### Two sources, kept independent

| Source | Carries |
| --- | --- |
| ESPN's numeric rugby leagues | Six Nations, Nations Championship, Rugby Championship, Rugby World Cup, Lions Tour, International Test Match |
| World Rugby's own match feed | Pacific Nations Cup and World Rugby Nations Cup, which ESPN has no league for at all, plus the Nations Championship finals weekend that ESPN's copy omits |

Neither may suppress the other. Each is fetched and parsed on its own, a
failure in one is recorded rather than thrown, and a competition reachable
through only one source still appears when the other is unreachable. What
could not be reached is **reported as unavailable** — which is a different
claim from a competition that answered with nothing. The Rugby Championship
publishes no 2026 fixtures under its own ESPN league; that is an empty
competition, not a broken one, and the build says so.

Fixtures are merged on **the source's own event id first**. Those ids are
authoritative only within the source that minted them — ESPN says `603247`
where World Rugby says a UUID — so they are namespaced, two ids from the
*same* source never merge however alike the fixtures look, and only where
the namespaces do not overlap does the fallback apply: both nations, plus
kickoffs within six hours. Nations alone is not enough, because South Africa
play New Zealand three times in four weeks.

Where the two disagree, the more specific competition wins over the
catch-all test bucket, and **World Rugby's venue wins** — ESPN files the
Perth Test as "Perth, Scotland" and the Jujuy Test as "San Salvador, El
Salvador", because `address.state` is a US field being made to hold a
country.

They also sometimes disagree about the **kickoff itself**, by fifteen to
sixty minutes. ESPN's reading is the one shown, because it agreed with World
Rugby on every fixture already played and is self-consistent across a series
where World Rugby is not — but that is a judgement, so the other reading is
kept on the fixture as `altStart` and counted in the build log rather than
discarded.

### Time, and the international date line

Every kickoff is stored as one absolute UTC instant, and every question
about a *day* is asked of `Intl` for the zone it is being asked about. No
offset is ever baked: Vancouver is UTC-8 for part of the year and UTC-7 for
the rest, which is why the label is **PT** and never "PST".

A Saturday afternoon in Auckland is Friday evening in Vancouver, and both
are true. The page groups the fixture under the reader's day — correctly —
and adds a short note saying whose Saturday it was: *Sat in Nigata*. That
note appears only where the two calendars actually differ, and only where
the venue's own UTC offset is known, because guessing one is how a fixture
ends up labelled with the wrong day in the wrong city.

### What is kept

Completed matches for the previous **three local calendar days**, upcoming
ones for at most **ninety**. Whole calendar days, walked with the local-date
setters rather than by subtracting seventy-two hours: on the two days a year
the clocks move, a flat subtraction lands at 23:00 and takes an extra day of
results with it.

Anything **unresolved is kept regardless of age**. A match abandoned
mid-second-half and never resolved is precisely the fixture someone is still
looking for, and age is not what should retire it.

Because "three local days" starts twenty-one hours earlier in Auckland than
in Vancouver and the build does not know where the reader is, the committed
file keeps a deliberate superset and the browser applies the exact rule.

### Following a rugby match that is on

The existing sixty-second model, with one competition-shaped difference:
rugby is polled because rugby is switched on, not because a followed nation
is playing. Starring Ireland must not stop the page following Argentina v
Australia.

**Nothing here reads a clock.** Eighty minutes of rugby routinely takes a
hundred, extra time is normal in a knockout, and a match can be stopped and
restarted — so a fixture is over only when the source says `completed`, an
unrecognised status reads as *unresolved* rather than as a result, and a
match past its kickoff that the feed still calls scheduled is exactly the
one worth asking about again. Half-time, delays and suspensions all keep the
poll running.

The two sources are asked separately here too, so a World Rugby outage
cannot cost the Six Nations its live scores — and a rugby failure is caught
on its own and can never set `liveOK`, which is the page's claim about
whether the *sports* API answered. There is no Vercel cron; the existing
GitHub Actions refresh is what rebuilds the file.

One quirk carried over from the other sports and confirmed for rugby:
**ESPN files a rugby event under its US Eastern date.** A 00:00 UTC kickoff
answers to the previous day, and asking for the UTC date returns an empty
scoreboard.

### Canadian carriage

Modelled per competition and never per nation — Ireland appear in the Six
Nations, the Nations Championship and a summer tour test, and a rule keyed
on "Ireland" would get two of those three wrong.

| Competition | Canada | Confidence |
| --- | --- | --- |
| Men's Six Nations | Premier Sports | confirmed |
| Nations Championship | Premier Sports | confirmed |
| Quilter Autumn Nations Series | DAZN | confirmed |
| British & Irish Lions | — | unknown |
| Everything else | — | unknown |

The 2025 Lions tour was on DAZN in Canada. That is a fact about 2025 and not
about the next tour, which is sold separately and has no announced Canadian
carriage, so it is recorded as **unknown** with the old listing named in the
note rather than carried forward. Anything unverified shows **Coverage TBD**
and is never marked *You have it*.

## The World Juniors are followed as one tournament

One switch, **World Juniors**, beside the NHL in the picker, shows every game of the men's under-20 championship. It is off until someone turns it on, and nations are not followed separately.

ESPN has no league for it, so `scripts/lib/world-juniors.mjs` reads the tournament's Wikipedia article through the MediaWiki API on every refresh, quick or full, from November to January. The rows ship in `data.json` under `worldJuniors`, apart from `fixtures`. Three rules worth knowing:

- **A score counts only when the article proves the game is over**: the winner is in bold and at least three period scores add up to the result. Editors sometimes type a running score, and there is no "final" flag. All 29 games of the finished 2026 article pass.
- **Results are not live.** They arrive with the first refresh after an editor records them. Until then a started game says "Status unavailable".
- **The clock is read from the article** ("All times are local, UTC−6"). With no stated offset, nothing is published rather than a guessed time.

A failed read, or an article that suddenly holds fewer games, keeps the previous rows and says why in `counts.worldJuniorsProblems`. Knockout games show TBD until the article names the teams. Carriage is TSN and RDS for every game, per Hockey Canada; the numbered TSN channel is not stated, so it is not shown.

## Race — why a game matters

Three questions, one page. **Games** is what is happening, **Where to watch**
is where you can see it, and **Race** is why it is worth watching at all.

A Race card is never a standings table. It shows the line that decides a
season — the last wild card, the fourth Champions League place, the last safe
position above relegation — with the places either side of it and the clubs
you follow. A button opens the full table for anyone who wants it. On a phone
a card is four or five rows.

The section sits **under recent results and above the schedule**, and it
arrives **shut**. Closed it costs one row, and that row does the work:

```
In the Race   2 RELEVANT
Blue Jays 1.5 back · Liverpool 2 pts from the UCL places
```

Whether it is open is remembered. Which cards are expanded to a full table is
not — that is a momentary "let me see the rest" rather than a preference.

### It appears because of your teams, not because standings exist

Standings exist all year for every league and almost none of that is worth a
place on your schedule. Visibility is one table of season-progress bands,
applied to every competition rather than written per league. Progress is games
played over season length, never a calendar date, so the rule is the
competition's own shape.

| Band | Season played | Behaviour |
| --- | --- | --- |
| early | under a quarter | Auto shows nothing at all |
| mid | a quarter | a club within **2** places of the line |
| late | three fifths | within **3** places |
| final | seven eighths | within **4**, and a race may stand on its own |

So three matches into a Premier League season nothing is drawn, however close
the table looks; by the run-in the title, the Champions League places, Europe
and relegation are all in scope. Following one hockey team shows no baseball
table, and a club that has played no matches is not in a race yet whatever
position a freshly seeded table gives it.

### One primary race per club, chosen by value

A club near the foot of a table is in a relegation battle. It is not also in
the title race merely because the two share a table, and listing both is
noise. So each followed club claims **one** race, and a card survives only if
some club claimed it, or it was pinned, or the closing weeks make it worth
watching on its own.

Distance decides which races a club is *in*. It is a poor guide to which one
matters, because a club fifth in the Premier League sits exactly on the Europa
line and one place off the Champions League line — and the story is the place
it is chasing, not the one it is standing on. So each race carries a declared
value and the most valuable of the close ones wins:

| Premier League race | Value | In Auto |
| --- | --- | --- |
| Relegation battle | 1 | yes |
| Title race | 2 | yes |
| Champions League places | 3 | yes |
| European places | 4 | **no — pin only** |

Value cannot reach past a line a club is standing on: a race more than two
places further away than the nearest one is not competing on value at all,
which is what stops the title race claiming a club that is level with the
Champions League cutoff four places below it. The same two numbers order the
board, so when the caps bite it is the least valuable race that goes.

Every competition declares its own values in the same table — survival before
the prize at the top, the prize before the places under it — so nothing here
is a rule about one league.

A card then shows the clubs it is actually for, not every club you follow in
that table. Showing all of them produced a relegation card that opened on the
league leader with two rows of ellipsis before reaching the actual fight. A
club whose own race did not survive the caps joins the nearest surviving one
rather than disappearing. At most two cards per competition and four in total.

### Auto, pin, hide

The default is Auto and needs no setting up. Inside the open section a
**Customize** list offers every race you could have, for the competitions you
follow, with three states each:

- **Auto** — the bands and values above decide.
- **Pin** — show it whenever there is a table to draw. A pin overrides the
  season phase and the Auto exclusions; it cannot invent standings nobody has
  played for. This is how the European places are seen.
- **Hide** — never show it.

A race Auto never surfaces says so in the list, so one that does not appear is
a decision rather than a mystery.

Preferences live in `gdn.races.prefs`, keyed on the stable race id, so hiding
the European places stays hidden when the zone that defines its line moves
from fifth to eighth. They are kept well away from team selection: changing
one never changes which teams you follow. A hidden race keeps its row in the
list, because otherwise there is no way back.

### Cutoffs are read from the source wherever the source states one

How many places qualify is not a constant. The Premier League sent **five**
clubs to the Champions League in 2025-26 and sends **four** in 2026-27, and
both numbers are in this repo's test fixtures precisely so that neither can be
hardcoded. So:

| Race | Where the line comes from |
| --- | --- |
| Champions League places, European places, relegation | ESPN's own per-position qualification notes |
| Champions League top 8 and top 24 | the same notes, read as a run of qualifying zones from the top |
| MLB wild card | the published games-behind column, which is measured *against the line* — the club reading `-` is the line |
| NFL division races | the same column, which in a division measures against the lead |
| NFL playoff places, top seed | **the only hand-held numbers**, carried with a note and a checked date the way a rights row is |

Every card says underneath it which of these it used.

### A zone label describes a position, not a team

At matchday one the Champions League table labels ranks 25 to 36 **Eliminated**
— and six of those clubs have played no match at all. The label is true about
the position and false about the club, so labels are used to find where a line
falls and are **never printed against a club**. The one per-team verdict shown
is ESPN's clinch letter, because that one is published per team; a letter that
is not in the known set is shown as nothing rather than guessed at.

### A carried table says that it is carried

If a standings source misses a run, its last good answer is kept so that one
outage does not empty the board. That kindness has a hard end at **48 hours**,
which is the same number in the build and in the page, so the file never ships
a group the page would refuse to draw and nobody is ever looking at standings
older than that however long a source stays down.

Below that limit the card is drawn, and it says on its face what it is: an
amber **Not current** chip with how long ago the table was actually read, and
a line under it saying this is where the table stood, not where it stands. If
the leading card is a carried one, the shut panel's headline says so too,
because a headline read at a glance is exactly where a stale figure would pass
for a live one. The age is measured from the last time the source answered,
not the last time the build ran, so a group cannot be quietly refreshed into
looking new.

A new season ends it immediately, whatever the age. A league answering in
February with a table nothing has been played in produces no usable group and
looks exactly like an outage, and carrying last season's final table into that
gap would be the most confident wrong answer this app could give.

### When there is nothing to say, it says nothing

A competition whose standings are missing, unreadable, or older than the
browser is willing to trust produces **no card** — not a card announcing a
problem. The home page has one job and an error panel is not it. The build
records what it could not read in `counts.standingsUnavailable`, which is
where a fuller standings view will surface it later.

The section is also hidden entirely while **scores are off**. Every figure in
it is a result, and a table that moved overnight tells you the outcome as
surely as a scoreline does.

### How it is built

`scripts/lib/race.mjs` normalises a standings payload into groups; the build
writes them to `data.json` under `standings`, structurally separate from the
fixtures and sharing nothing with them but the team id. No browser asks a
standings endpoint. Six requests per build cover four competitions, and the
volatile figures ESPN publishes beside them — playoff percentages, magic
numbers — are deliberately not read, because they move on every run whether or
not a game has been played and would put a commit and a site rebuild on the
schedule rather than on the results.

Adding the NHL, the NBA or MLS is a row in `RACE_SOURCES` and a row in the
page's `RACES` table. Nothing else changes.

## Data

**Every fixture on this page is a real one.** There is no schedule generator: what you see came from a published feed, and where the feed has nothing, the page shows nothing.

Sources, in precedence order:

1. **`data.json`, built by a scheduled GitHub Action.** One machine talks to the sports API every three hours and commits the result, so an ordinary visit is a single request to this repo's own domain. A competition's whole window is asked for in one ranged request where ESPN accepts that form and one request per day where it does not — about 35 requests for the entire file on the ranged plan and about 1,400 on the per-day plan (1,397 measured on 29 Sep 2026, of which the three national-team feeds are 261), which ESPN's refusal of the range since 15 Sep 2026 has made the plan in use; `counts.planByComp` in the file says which each competition got — and a competition that vanishes between runs stops the build rather than publishing a file with a league missing. See `scripts/fetch-data.mjs`.
2. **Live top-up.** Only a matchup in today's personal **What's On** agenda that is live—or has reached kickoff without a resolved source status—is checked for a moving score. Team sports update once a minute in the open app; tennis uses a small cached endpoint at most once every ten minutes. Returned scores redraw the full main-table row, while the What's On strip remains matchup-only.
3. **Direct fetch**, if `data.json` is missing or more than 12 hours old — a stalled job degrades to the old behaviour rather than an empty page.
4. **`LIVE_FIXTURES`** — a small hand-checked set with Canadian listings, for when nothing can be reached.
5. **Remembered results** — a final score, once seen, is kept in that browser for a week, so a game you missed still shows its score when the feed is down. Each stored row carries the source's event id (store `v3`), so a recalled result meets the fed copy of the same fixture on the same primary key as everything else. A `v2` store is migrated rather than discarded — a row without an id reads correctly as a row that has none — and a store is deduplicated on load, which clears out the pairs written before the club comparison was fixed.

Canadian carriage always comes from the rights table, never from ESPN, whose broadcast data is US-facing.

**No code path invents a score or a fixture.** Where something can't be fetched, the page says so.

### Endpoint quirks worth knowing

Each of these cost real debugging time and is handled in both the client and the build script:

- A game is filed under its **US Eastern date**. A 7:05pm EDT game is the 21st to ESPN and the 22nd in UTC; ask for the wrong one and the day comes back empty.
- The **season schedule carries no live score**, and omits games entirely. A finished game can read `STATUS_SCHEDULED` 0-0 there, so it is queried for fixtures and never trusted for a result; the scoreboard supplies both, and the copy carrying a score wins.
- **A `YYYYMMDD-YYYYMMDD` range has behaved three ways.** It once returned only the first day. Re-measured on 9 Sep 2026 against one request per day, by event id, it returned the whole span — baseball 273 against 273, the Premier League 30 against 30, the NFL 32 against 32 — and the build moved onto one such request per competition. On 15 Sep 2026 ESPN began answering the form with HTTP 400 (`Failed to get events endpoint.`) on every league, while a single day (`dates=YYYYMMDD`) carried on answering. The build therefore tries the range first and, when it is refused, asks one day at a time; `scripts/check-range.mjs` re-checks the range nightly, and fails only if a range that *answers* covers fewer events than the days inside it — the silent truncation the build cannot see. A refused range is logged as the handled condition it now is, with the build on its per-day plan, and passes. The refused response is saved in `tests/fixtures/espn-scoreboard-range-400.json`.
- **`limit` is honoured to exactly 1000 and silently collapses to 25 above it**, so the most generous-looking value returns almost nothing. A response that comes back exactly full is indistinguishable from a truncated one, so it is never believed: the range is halved and asked again, and a single day still at the ceiling stops the build. Baseball needs this — 13 events a day league-wide is about 1,090 across the window.
- **A result is asked for by its own event id, not by the day it falls on.** The date scoreboard is one page for a whole day, so every score on that date depends on that page being complete, and a fixture missing from it is one nothing can settle — Royals at Blue Jays on 26 Aug 2026 sat at `scheduled` for hours after the final out while `summary?event=401816683` had the full result. Status and scores live under `header.competitions[0]`; the rest of the response — boxscore, play-by-play, odds, standings, 892 KB of it for one baseball game — is parsed and dropped. A summary states no venue there, filing one under `gameInfo`, so a top-up patches the fixture rather than replacing it and the venue already known survives. The date scoreboard is still queried: it discovers games the season schedule omits, and it is the only thing a fixture carrying no event id can be asked about.
- Sources fail independently. Out-of-season cup competitions 404 as a matter of course, and one of those must never be able to blank the rest of the page.
- A fixture and a scoreboard event are matched on **the source's own event id first**, never on team ids. The committed file mints a synthetic id for any club it could not map to the roster, so one club reads `feed:EPL:FUL` in the file and `ful` from ESPN; comparing those raw left a game showing as scheduled while it was live at 1-2. Team identity decides only which way round the score goes, and a score whose orientation cannot be established is dropped rather than guessed.
- **A fixture's location is a fact about the fixture, not the home club.** ESPN states `competitions[0].venue` on nearly every soccer and North American event — of 704 soccer fixtures in the file at full rosters, one carries none, a Champions League tie involving a club from a smaller association — on both the scoreboard and the per-team season schedule. That is what the location line uses. It previously read the home team's nominal city and showed it only when that city happened to differ textually from the club's name, which was wrong twice: an English club is usually named after its town, so `Liverpool` hosting at `Liverpool` compared equal and the line vanished while `Vancouver Whitecaps` kept it; and a club's city is not the match's location — the 2026 League Cup final is filed as "Manchester City at Arsenal" and played at Wembley. There is deliberately **no club-to-ground mapping**, because a mapping is exactly what breaks when a match moves. Stated by the source, or blank. ESPN's `team.location` is not a town for soccer (it reads "Ipswich Town", "New York City FC"); it is kept only because the roster matches against it.
- **A standings response is not in standings order.** Eliminated teams are hoisted to the front of the array: the American League list opens on a fifteenth seed, and a completed AFC season closes on the first. A group is ordered by a published seed, rank or games-behind figure, and one that has none of those is dropped rather than shown in the order it arrived — which is why the NFL shows no playoff picture in week one, when every seed is `0`.
- **The same stat name means different things in different standings views.** In the wild-card view the overall record is blank, division win percentage reads `0.000`, and games behind is measured against the third wild-card place with a *negative* value for a club holding a cushion. Each source in `RACE_SOURCES` records which view it reads.
- **The MLB response disagrees with itself about the season**, saying 2027 at the top of the payload while its own standings block says 2026. The standings block is the one read, and it is what stops last season's final table being carried over an empty new one during an outage.
- **A qualification colour can arrive malformed.** The Premier League's Europa League zone currently comes back as `##B5E7CE`, with two hashes. It is repaired if it can be, and dropped if it cannot.
- **`data.json` is served with `max-age=600`.** The page re-reads it on every full pass — startup, the quarter-hour timer and a return to the tab — and asks for a revalidation instead of accepting a copy the browser may hold for ten minutes, otherwise a score the scheduled job has already committed stays invisible. An unchanged file costs a 304 and no body; the API calls keep ordinary caching. On iOS the native bridge does the same by hand: it keeps the ETag beside the saved copy, sends it as `If-None-Match`, and on a 304 neither parses nor rewrites anything. Vercel does return an ETag and a 304 for `/data.json`; checked against the live site on 12 Sep 2026.

Where neither copy carries an event id, two fixtures count as the same game only when both clubs match **and** they start within four hours — not merely on the same date, or a baseball doubleheader would collapse into one game.

"Both clubs match" means **every name a club is known by**, not one id each. A single id could not answer it: the reader that resolves a club to the roster answers `kcr` and the reader that could not answer `feed:MLB:KC`, and those never compare equal. That is what put one game in Recent results twice — a live read and the committed file describing the same Royals fixture, neither of them wrong.

### What gets polled, and when

A live score is a number that changes, so following one means asking again. Asking too often is rude to a free endpoint and flattens a phone battery, so the rules are narrow and all in one place:

- Only fixtures involving a **followed team**, and only while **Scores on** is enabled — with scores hidden there is no number on screen to keep current.
- Every **60 seconds** while a fixture is active or its status is unknown. That deliberately includes halftime, delays, extra time, overtime and shootouts: ESPN reports all of them as `state: "in"`, and the page reads that field rather than trying to recognise each phase by name.
- **The minute pass asks the score source only.** It tops up whatever schedule is already in hand and reads no file. `data.json` changes every three hours, so it is re-read by the quarter-hour pass, on return to the tab and at startup — not sixty times an hour, which on a phone was a whole download and a rewrite of the offline copy each time.
- **A failing source is asked less, not decided about.** When a score request is unreachable, refused with 429 or answered with a 5xx, the minute poll waits twice as long before the next pass, up to the quarter-hour the slow refresh already keeps, and returns to a minute after the next pass in which every request answers. A 404 is an answer, not an outage. A failed request never changes what is on screen: no score is invented, none is removed, and no game is declared over.
- **Nothing once ESPN says `completed: true` or `state: "post"`.** A final is asked about once and then left alone; the scheduled rebuild of `data.json` carries the rare post-final correction.
- **Elapsed time never ends a game.** A delay, extra innings and a postponement are indistinguishable from a clock, so only the source can say a game is over.
- **One refresh at a time.** The minute poll, the quarter-hour poll, the team picker and a returning tab can all ask at once; a caller that asks while a pass is running joins it rather than starting a second.
- **Paused while the tab is hidden**, with one immediate refresh when it comes back.
- **Cycling is never polled.** A stage podium is a result, not a live feed, and there is no live cycling source to poll; it arrives with the committed file.
- **Tennis has a narrow live path.** The scheduled fixture build still reads ATP and WTA every three hours and includes a normalised copy in `data.json` for first load and offline use. While a followed tennis matchup in today's What's On is live or unresolved after its start, the open app asks `/api/tennis` at most once every ten minutes. Vercel shares each normalised answer from its edge cache for five minutes, so viewers never download the two multi-megabyte ESPN scoreboards themselves and do not each create duplicate upstream work.

A fixture that has already been given a score is still polled while it is under way. Not doing that is what once froze a match at its halftime score for the rest of the night.

Each team-sport poll spends **at most eight summary requests and twelve scoreboard requests**, bounded again by the games in today's What's On. The two caps are separate because a summary buys one game while a scoreboard buys a whole day. Yesterday's results, tomorrow's fixtures and unrelated leagues are left to the normal three-hour build.

### What the list puts first

The page answers one question — what is on, and where can I watch it — so the
list is ordered to answer it and then get out of the way.

1. The welcome banner, for a first visit only.
2. The competition filters.
3. A one-line hint pointing at **My services**, until a first subscription is
   marked. Then never again.
4. **Recent results**, collapsed. Its summary is written to be useful while it
   is shut — "last 3 days · 4 games · 4 final scores" — so opening it is a
   choice rather than the only way to learn anything. That summary is
   spoiler-safe: **with scores hidden it counts games and stops**, because how
   many have a final score is itself a fact about the outcomes. Three settled
   out of four says the fourth was postponed, and a count that moves while a
   game is on says it just finished. Whether it is open is remembered per
   viewer in `localStorage`, under `gdn.results.open`.
5. The day sections, today first.
6. The rights table and the data note — reference, not answer.

Results used to sit below the schedule, which meant scrolling past every
fixture in the window to see last night's score, which is the thing people
check first in the morning.

**Configuration lives in the header.** *My teams* and *My services* are two
buttons side by side, each opening a full-width drawer under the header — one
at a time, because two of those strips open together leave a phone with no
schedule on screen. The services drawer holds the checkboxes with their
per-service game counts, the coverage summary ("47 of 76 games in the next 90
days are covered by what you have"), and the unconfirmed-carrier note. That
was a panel in the page body, below every fixture: it is set up once and then
almost never touched, which is exactly what should not occupy the answer to
"what is on tonight". The per-row *You have it* / *Needs X* chips are
unchanged.

At 320px the bar wraps to two rows: the wordmark and the view switch, then the
score eye and the two drawer buttons with their short labels. The score
toggle drops to its icon there and keeps an `aria-label`, since it is the
control that decides whether the page spoils a result.

### Knowing when the refresh has stopped

A dead cron looks exactly like a quiet week. On 27 August 2026 the **Refresh
fixtures** schedule stopped firing after 14:31 the previous day; every
workflow that did run was green, the site stayed up, and the only symptom was
a person eventually noticing a finished game still reading "scheduled".
Roughly eight runs were missed before anyone looked.

`.github/workflows/freshness-sentinel.yml` runs hourly and asks **the deployed
site** — not the repository — for `data.json`. A build that commits but never
deploys is the same outage seen from outside, and reading the committed file
would miss it. If `generated` is more than **eleven hours** old, or the file is
unreachable or unreadable, it opens a single pinned issue labelled
`stale-data` and rewrites that issue's body on every subsequent check rather
than commenting again. It closes the issue once the served file is current.

Eleven hours is where the threshold settled after seven proved too tight. The
refresh is scheduled every three hours, but GitHub's scheduler lands the runs
anywhere from 2.3 to 7.9 hours apart, and at seven the sentinel opened four
issues on a refresh that was working (#12, #13, #15, #16), each closed by the
next healthy check. Eleven is three hours over the worst gap seen. It has to
clear the build's own `MAX_AGE`, which rewrites the stamp at six hours even
when no fixture moved, or the sentinel would be reporting the build working
as designed, and it has to stay under four refresh intervals so a dead cron
is still named the same day; the tests assert those relationships rather
than that any one number is eleven.

An alert nobody has watched fire is a hope rather than a safety net, and this
one cannot be exercised by waiting — it only opens an issue when the site is
genuinely stale, which is the thing it exists to prevent. So the workflow
takes a **`drill`** input: run it by hand with `drill` set and the threshold
drops to zero for that run, the alert opens and pins as it would in earnest,
and the next healthy hourly check closes it. A drill issue says so in its
first line and in its title, so that nobody reading the issue history later
takes a deliberate test for an outage that happened; if a real outage were to
reuse that issue, both are rewritten and it stops calling itself a drill. The
schedule cannot trigger a drill — `inputs.drill` is empty on a scheduled run.

The limit, stated because it would otherwise be mistaken for cover: the
sentinel is itself a scheduled workflow. It catches a refresh that has stopped
while Actions is otherwise working, which is the failure that happened. It
cannot catch GitHub's scheduler stopping altogether, because then it stops
too.

### Ops notes

**Starting the refresh on time (December 2026).** GitHub's own scheduler
skipped most of the three-hourly runs: in the first half of December about
two a day landed, some twelve hours apart. The `cron:` line stays as a
backup, but the refresh is now started from outside through GitHub's
"run workflow" API, which starts within about a minute. The workflow takes
a `mode` input:

- `full` (the default, and what scheduled and push runs use): the whole
  84-day window, about 1,400 ESPN requests.
- `today`: only the three US Eastern days around now (yesterday, today,
  tomorrow), about 60 scoreboard requests plus the standings, rugby,
  cycling and tennis requests every run makes. Every fixture on another
  day is carried from the previous `data.json` unchanged, so the file still
  covers the whole window; only a `full` run adds new days at the far end.
  The mode is written to `counts.mode`. With no usable previous file
  (including one from before `counts.seasonYears` existed) a `today` run
  builds in full.

The refresh pacer (`.github/workflows/refresh-pacer.yml`, added with the
"today" mode) does the starting. It is one job that stays awake for five and
a half hours, asks `scripts/lib/pace.mjs` every five minutes whether a
refresh is due, and dispatches one: `full` every three hours, and `today`
every 30 minutes from noon to 1 a.m. Eastern. Before its time runs out it
dispatches its own successor, so one pacer is always awake. It needs no
secret and no outside service: `GITHUB_TOKEN` is allowed to start
`workflow_dispatch` runs, and Actions minutes are free on a public
repository. Its own two-hourly cron restarts the relay if a hand-over is
ever lost. To pause it, disable "Refresh pacer" in the Actions tab.

Every run that changes a fixture commits, and every commit deploys on
Vercel, whose Hobby plan allows 100 deployments a day. The pacer's schedule
tops out around 34 refreshes a day (8 full, 26 today), and only those that
change something commit. An outside timer (for example cron-job.org calling
`POST /repos/priddell3-jpg/game-day-north/actions/workflows/refresh-data.yml/dispatches`
with `{"ref":"main","inputs":{"mode":"today"}}` and a fine-grained token
limited to **Actions: read and write**) works too, if the pacer is ever not
wanted.

**Watching the feed (December 2026).** Is It On? stays on ESPN's free,
undocumented feed, so the job is to notice fast when it stops or changes.
Three layers, all inside GitHub, no cost:

1. **The build refuses bad data** (already here): a league missing or
   thinned, or a day that cannot be fetched, fails the run and the last
   good `data.json` stays published.
2. **The feed watch** (`scripts/feed-watch.mjs`, judged by
   `scripts/lib/feed-health.mjs`), run by the refresh pacer every 15
   minutes. It opens one issue labelled `feed-down`, **assigned to the
   owner so GitHub emails them**, when three refreshes in a row fail or
   none has succeeded for four hours ("the refresh is failing"), or when
   the committed data stops looking right: three or more games (and a fifth
   of them) that started 6 to 48 hours ago still not final, or three
   finals with no score ("the data has stopped looking right"). The issue
   quotes what the failed run printed before it stopped, is rewritten on
   every check, and closes itself on recovery. Replayed against the real
   run history it would have fired about 16:00 UTC on 15 September (the
   sentinel fired at 19:11) and on the first day of November's outage
   (below), which the sentinel reported without a reason for nine days.
   To see it work end to end, run "Feed watch drill" by hand in the
   Actions tab: the issue says it is a drill, and the pacer's next check
   closes it within 15 minutes.
3. **The freshness sentinel** (below), now started every hour by the
   pacer, so it no longer waits on GitHub's cron. It asks the deployed site
   rather than the repository, so it also catches a refresh that commits
   but never deploys. Its issues are now assigned to the owner too.

What to do when one fires: [docs/FEED-RUNBOOK.md](docs/FEED-RUNBOOK.md),
one section per kind of failure, with who does each fix and which need
Pat's yes. Each `feed-down` issue names its likely cause and links there.

Visitors meanwhile: the page keeps showing the last good file, asks ESPN
directly for anything in progress once the file is 90 minutes old, and says
"Showing an older schedule" after 12 hours.

Outages, in order, with what held and what did not.

- **15–16 September 2026 — ESPN began refusing ranged scoreboard requests.**
  From 11:53 UTC on the 15th every `dates=YYYYMMDD-YYYYMMDD` request answered
  HTTP 400 (`Failed to get events endpoint.`) on all thirteen competitions,
  while single days went on answering. The build treated the refusal as the
  fatal failure it was — a request that is a competition's entire window —
  so four scheduled runs (#226–#229) died in the "Build data.json" step and
  nothing was published for about 27 hours. **The publish guard held:** no
  file with a league missing was ever committed or served; visitors read the
  last good `data.json` and the page's direct-fetch fallback. **The sentinel
  caught it,** opening #41 at 19:11 UTC once the served file passed the
  threshold, and closed and unpinned it on the first hourly check after the
  fix (#42) published. **GitHub's cron drift delayed the all-clear:** the
  refresh was landing five to seven hours apart rather than three, so the
  merged fix waited on the next slot and the sentinel on the one after that.
  **The gap was the range check's blind spot:** `scripts/check-range.mjs`
  had read an HTTP error on the ranged request as "could not be checked" and
  exited 0, so the nightly run on the morning of the 16th reported the very
  failure it existed to see as a pass. The build now falls back to one
  request per day when a range is refused, the check treats a refused range
  as the handled condition it has become and fails only on silent
  truncation, and the sentinel threshold moved from seven hours to eleven
  because the same scheduler drift had already false-alarmed four times.

- **6–15 November 2026 — MLB's off-season emptied its scoreboard.** The
  collapse guard read MLB going from 20 fixtures to 0 as an outage and
  failed every refresh for nine and a half days (30 runs). **The publish
  guard held** and visitors read the 5 November file. The sentinel's #60
  was open the whole time, but unassigned and saying only that the file
  was old, it sat until the 15th. This is why the feed watch quotes the failed
  run's own words and assigns its issue.

### Debt: the cycling calendar was typed by hand

- **20–27 September 2026 — the Road World Championships were not on the page,
  and nothing said so for a month.** They ran in Montreal. The race list in
  `src/page.html` (`const CYCLING`) was typed by hand on 22 August from
  ProCyclingStats' WorldTour calendar and held six races; the Worlds were
  never one of them, and no part of the build compared the list with
  anything. It was not a failed fetch or a parser that broke. There was no
  check to fail.

  **What now guards it**, all in `scripts/lib/cycling-calendar.mjs` and run by
  the build on every refresh:

  1. **The season is read and compared with the list.** The build fetches
     Wikipedia's season article (`2026 UCI World Tour`), parses its calendar
     table, and writes every race the hand list lacks that is still to come
     or finished in the last eight days to `counts.missingRaces`, with a
     loud line in the log. Earlier ones are counted in
     `counts.missingRacesEarlier` rather than listed — thirty of them, today
     — because a list of thirty is how the one that matters goes unread.
  2. **The World Championships are watched by name.** This is the part that
     matters for the miss itself. They are not a WorldTour race and appear in
     no WorldTour calendar, so the season check alone would have passed every
     day of that month. The build reads `<year> UCI Road World Championships`
     as well and reports it the same way. Run against the saved articles with
     the clock set to 24 August, the check names exactly one race: the
     Worlds.
  3. **A race the page types must have a source its results come from.**
     `tests/cycling-calendar.test.mjs` fails if any `CYCLING` entry has no
     `CYCLING_SOURCES` entry of the same name and the same dates. It is
     enforced for every entry, not only those already past, so it fails when
     the race is typed rather than on whatever later date the race happens
     to start.
  4. **The calendar is generated, and the page prefers it.** The season's
     races go into `data.json` as `cyclingCalendar` and the page draws each
     from there, keeping the hand list for any race the file does not name
     and as the fallback when the file has no calendar. The 2027 season is
     picked up with no change here once its article exists and the window
     reaches it.

  **What is still typed by hand, and what is not.** Stage lists are read from
  each race's own article, not typed: the parser is held to a known answer —
  the twenty-one stage dates of the 2026 Vuelta as Wikipedia states them are
  exactly the twenty-one typed here from ProCyclingStats, rest days included
  — and to the Tour de Suisse and Paris–Nice. A stage list is refused unless
  it is numbered without a gap, moves only forward, and starts and ends on
  the race's own dates. Where an article has none yet, a race the hand list
  carries keeps its typed stages; a short stage race becomes its days,
  labelled as days; and a Grand Tour becomes its first and last day only,
  because spreading twenty-one stages over twenty-three days puts a stage on
  a rest day. Those are named in `counts.missingStages`.

  **What this does not do.** The Worlds are reported, not added. Putting them
  on the page is a decision — which of thirteen events, and under which
  rights rule, since the `UCI` row claims FloBikes for the WorldTour and the
  Worlds are not the WorldTour — and until it is made `counts.missingRaces`
  will name them every September. Nothing here checks the women's WorldTour,
  the ProSeries, or any other championship. And the check is not fatal by
  design: if Wikipedia cannot be read, `missingRaces` is `null`, meaning not
  checked, and the page falls back to the previous calendar and then to the
  hand list.

### Tennis is a sport, not a list of people

The question this has to answer is *what tennis is on today, and where can I watch it* — which nobody should have to know a player's name to ask. So the top level is the tour: switch on ATP, WTA or both, and the default from there is every tournament in them. Narrow to a tournament only if you want to. Players are **starred**, never selected, exactly as rugby nations are: a star marks a row, it never decides what is on the board.

**It ships dark.** With no tour switched on there are no rows, no chips and no tennis in the file a browser reads. Turning a tour on is a deliberate act.

ESPN publishes tennis as a tournament containing *groupings* — men's singles, women's doubles, mixed doubles — each containing the *competitions* that are the actual matches. That is a different shape from the one event per game every other sport answers, so it has its own parser in `scripts/lib/tennis.mjs` rather than the team parser being taught to guess.

Four things about that feed are load-bearing:

- **It is about 3.6 MB across the two tours**, and a Grand Slam is published in full under *both* — the US Open's men's singles matches appear identically in the ATP and the WTA scoreboard. Deduplicating by ESPN's competition id is the only thing that collapses them.
- **Every competition carries a `tournamentId`**, and the event's own id is `{tournamentId}-{season}`. That is what makes a tournament filter possible at all, and it is why the filter keys on the id rather than the name — sponsors rename these mid-season.
- **Most matches have no usable time.** ESPN says so itself with `timeValid: false`, and an unplayed third round carries a placeholder of midnight Eastern. The day is shown and the clock is not invented.
- **An unfilled slot in a draw is still published as a competitor**, with a negative athlete id and the name `TBD`. It is a placeholder, never a person, and a line with two of them is not a match at all.

Because of the size, the browser never reads that feed. The scheduled build and the fixed-purpose `/api/tennis` function do, keep the singles, and return the same normalised block — about **440 bytes a match**, so a Grand Slam day costs roughly 67 KB before compression. Tournament facts are described once in a `tournaments` list rather than repeated on every one of a Slam's hundreds of matches, and that same list is what the picker offers as a filter, so a filter can only ever offer something with matches behind it.

**Tennis keeps its own retention window**, deliberately narrower than the fixture window's eight days back and seventy-five forward. ESPN publishes singles draws about two days either side of today, so seventy-five days forward would be seventy-three days of nothing — false precision that makes the contract look richer than the data. Three days back is a payload decision of its own: a Slam day is 153 matches, and a longer tail buys mostly qualifying rounds nobody asked for. The two numbers are named constants in `scripts/lib/tennis.mjs` so they read as a decision rather than an oversight.

**The tournament list is what is being played this week, not a season calendar.** `?dates=YYYYMM` does return a month of tournaments, but the ones that have not started carry no matches, so they would be options that show nothing.

**Canadian coverage is modelled per tournament**, which is what the rights actually attach to. Two sources were checked — ATP's own broadcaster list (TSN for the tour, Sportsnet for the Canadian Masters) and the US Open's international broadcaster page (TSN and RDS). Neither covers the WTA tour, and a Grand Slam's rights are sold separately from the tour deal, so Melbourne, Paris, Wimbledon and every WTA event outside a Slam resolve to **Coverage TBD** rather than being assumed to follow the tour. Uncertain coverage is never counted as a service you have.

Only singles; no doubles, juniors, exhibitions or team competitions in this phase.

### Keeping the roster in step

`ROSTER` in `scripts/fetch-data.mjs` mirrors `TEAM_ROWS` in `src/page.html`. Add a team to one and add it to the other, or the picker will offer a team the build never fetches.

Rugby needs no such pairing: the nations offered for starring are derived
from the fixtures actually loaded, so the list cannot drift from the feed
and cannot offer a nation with nothing to show. The one list that does have
to be maintained is the nation registry in `scripts/lib/rugby.mjs`, and the
build warns loudly about any competitor name it could not place.

## Running it

```bash
node build.js        # wraps src/page.html into a standalone index.html
python3 -m http.server 8000
```

`src/page.html` is the source of truth: a fragment with no `<!doctype>`, `<head>` or `<body>` of its own. `build.js` wraps it into the standalone `index.html` that GitHub Pages and Vercel serve. The deployed application is static except for one fixed-purpose, read-only Vercel Function at `/api/tennis`; there is no database, account system or server-side secret. The function accepts no upstream URL or mutable input and only normalises the two hardcoded ESPN tennis scoreboards. `data.json` remains the durable fallback built by the scheduled job.

### iOS

The iOS app uses Capacitor 8 and requires Node 22 or newer plus Xcode 26 or newer. Its application shell is always the locally bundled `dist/` build; `capacitor.config.json` deliberately has no `server.url`. It also sets `ios.zoomEnabled`, because Capacitor's default is to disable zoom by cutting a pinch off after it has begun, which left the page stuck slightly enlarged until a relaunch; with it on, the app pinch-zooms like the website, and pinching back out returns to 1:1.

```bash
npm ci
npm run ios:sync
npm run ios:open
```

`npm run ios:sync` rebuilds the ordinary root `index.html`, stages that page, the current `data.json`, the local fonts and the native bridge in `dist/`, then copies them into the Xcode project. The project is `ios/App/App.xcodeproj`.

Install the iOS project's dependencies with `npm ci` only, never pnpm or yarn. `cap sync` writes the resolved path of each plugin into `ios/App/CapApp-SPM/Package.swift`, and a pnpm install resolves to a `node_modules/.pnpm/...` store path that exists only on the machine that ran it; `tests/ios-shell.test.mjs` fails if such a path is ever committed.

At cold launch the Xcode console prints one `JS Eval error A JavaScript exception occurred` line before `WebView loaded`. That is Capacitor firing its `resume` document event on scene foregrounding before the WebView has loaded any page, so `window.Capacitor` does not exist yet. It comes from the framework, predates this project's iOS changes, and has no effect on the app: every native call after it succeeds. It does not need re-investigating.

On iOS, `data.json` refreshes from `https://game-day-north.vercel.app/data.json`. A validated response replaces the last-known-good copy in the app's Library directory. If that request fails, the app opens the saved copy; if there is no saved copy yet, it opens the snapshot bundled with the app. The page always displays the source and the payload's own `generated` freshness. ESPN and World Rugby JSON requests use Capacitor's native HTTP API, so the `capacitor://localhost` WebView does not depend on cross-origin browser permissions. External web links open through the system browser.

Preferences keep their existing `gdn.*` localStorage keys under Capacitor's stable local origin. Share links retain the same hash format and use the public web URL rather than a local `capacitor://` address.

Game-time alerts are an iOS-only setting, "Remind me about my teams' games", in the My teams drawer; it is off by default, kept in `gdn.remind`, and hidden on the website. A "When" choice under it (`gdn.remind.when`) picks the timing: the morning of the game, or 3 hours, 2 hours, 1 hour (the default) or 30 minutes before. "The morning of" is one summary at 8 a.m. on the phone's clock for each day a followed team plays, listing that day's games from 8 a.m. to 8 a.m. the next day, so an early kickoff is in the previous morning's summary. They are local notifications (`@capacitor/local-notifications`): the page works out the list and the phone fires each one itself, so there is no push service, no token and nothing sent anywhere. iOS is asked for permission only when the setting is turned on, never at launch. The list covers every upcoming game of a followed team in the next 14 days, hidden competitions skipped, nearest first, capped at 50 because iOS keeps at most 64 pending; it is replaced whole (cancel everything pending, schedule what is true now) after each schedule load, on return to the app, when the timing changes and when a saved choice changes it. A reminder reads "<Away> at <Home>" and "Starts in 1 hour · on <carriers>" from the rights table, in its own confidence, and never carries a score. `window.GDNNative.alerts` in `src/native-bridge.js` is the whole native surface (`status`, `request`, `replace`, `clear`), and `src/alert-list.mjs` is the check every list passes before anything is cancelled or scheduled.

### Hosting and security boundaries

GitHub is the source repository and runs the scheduled sports-data builds. Vercel is the canonical public site and the iOS app's `data.json` origin. GitHub Pages can remain a static backup, but only the Vercel address is used in native code and share links.

The iOS WebView never loads the Vercel page as its application shell. HTML, CSS, JavaScript, and fonts are copied into the signed app. Network responses are data only: the native bridge accepts HTTPS JSON from the exact hosts in `src/native-bridge.js`, and the page validates a remote schedule before replacing the last-known-good cache. External HTTPS links leave the WebView and open in the system browser. ATS remains at its strict default because `Info.plist` carries no arbitrary-load exception.

The web build uses a content security policy that hashes its application script and limits network connections to the same known data hosts. Vercel adds clickjacking, referrer, MIME-sniffing, and browser-permission headers from `vercel.json`. Dependabot proposes dependency and GitHub Actions version updates monthly, while workflow actions are pinned to exact revisions. See `SECURITY.md` for the rule on secrets and private vulnerability reports.

A future paid sports-data key must live behind a protected server endpoint; it must never be placed in `src/page.html`, `src/native-bridge.js`, `data.json`, an iOS bundle, or any other client-visible file.

### GitHub Pages

Settings → Pages → deploy from `main`, folder `/ (root)`. `index.html` is committed, so it serves as-is.

## Keeping it current

A scheduled task refreshes `LIVE_FIXTURES` daily and re-checks the rights table (`data/rights.json`) weekly against primary sources. That matters more than it sounds: 2026-27 is the first season of a new 12-year Rogers deal, so Hockey Night in Canada is no longer on CBC, Sportsnet has Saturday and Monday, and Prime Video has Wednesday nights exclusively. Any model of Canadian hockey built on the previous decade is wrong right now.

## Roadmap

- [ ] Service worker + manifest so it installs to an iPhone home screen
- [ ] Web push for pre-game alerts and time changes (iOS 16.4+, home-screen installs only)
- [ ] Cache API responses so a reload isn't a cold fetch
- [ ] Resolve FA Cup Canadian carriage before the third round in January
- [ ] Resolve Concacaf Nations League carriage in Canada; it is `unknown` today
- [ ] World Cup qualifying when it starts in 2027, and women's national
      teams once the team matcher is scoped by competition — see
      "A national team is followed like a club"
- [ ] Show the round, not the table position, once the Champions League
      reaches the knockout in February — see below
- [ ] Six Nations table for the rugby rows, in January — see below

### The Champions League from February, and why it is not built yet

2026-27 is the third season under the league phase format and there is no
group stage at any point. The league phase runs to January; knockout
play-offs are in February, the round of 16 in March, quarter-finals in
April, semi-finals into May, and the final on 5 June in Madrid.
Confirmed with UEFA.

From February a table position stops meaning anything for a club in a
two-legged tie. The row wants the round — "Round of 16",
"Quarter-final" — where today it says a place in a table that has
finished.

**The constraint, recorded so it is not rediscovered in February: no
fixture carries a round.** Zero of 1853 fixtures in the committed file
have a `stage` field, and `label` holds status strings like "FT" and
"Final/11" rather than a round name. Showing a round therefore needs
round extraction added to `scripts/fetch-data.mjs` first, not a change to
the page. It costs nothing to leave until January, because the league
phase has a table and every knockout tie is months away.

Tennis already does this, and its `nextOpponentLine` is the shape to
copy: it reads `round` off the match and orders by start time, because
rounds are not orderable by name.

### Rugby tables: one competition's worth, and not the one in season

Assessed against the sources already in use. `site.api.espn.com/apis/v2`
is the host the Race and record tables already come from, and the league
ids are already in `RUGBY_COMPS`, so nothing new would be introduced.

| Competition | Standings | Usable |
|---|---|---|
| Six Nations | 6 rows, ranks 1-6 | yes |
| Nations Championship | 12 rows in one node, ranks repeat | no, two conferences are merged and the normaliser rejects a group whose ranks collide |
| The Rugby Championship | 200, no standings block at all | no |
| International Test | none, correctly | n/a |

Two further things a rugby record would need. The feeds publish
`gamesWon`, `gamesDrawn` and `gamesLost` rather than the `wins`, `ties`
and `losses` every other sport uses, so `rowFrom` would need the mapping.
And `overall` is a form string — "WWLWL" — not a record, so it cannot be
passed through.

So it is one competition, fifteen matches over seven weekends, for two
extra requests and a field mapping. Worth doing in January before the
Six Nations, not worth doing now: the competition actually in season, the
Rugby Championship, is the one that cannot be done at all.

## License

MIT
