# When the ESPN feed goes down: what to do

The feed watch opens an issue labelled `feed-down`, and the freshness
sentinel one labelled `stale-data`. Each `feed-down` issue names a
**likely cause**. Find it below. Every cause says what visitors see, what
to try in order, who does it, and whether it needs Pat's yes.

**Who does what.** *Self-heals* needs nobody. *Claude* (App HQ) can rerun
workflows, read logs and open a fix PR. A fix PR is reviewed by Claude and
Codex, and **merging it needs Pat's yes**, like any change to main. *Pat*
covers anything on his accounts (GitHub settings, Vercel, money).

**What never needs a panic.** The build never publishes a file with a
league missing. While the feed is down, visitors see the last good
schedule. After 90 minutes the page also asks ESPN directly for live games,
and after 12 hours it says "Showing an older schedule".

---

<a id="push-race"></a>
## push-race: one failed run, "rejected" or "failed to push"
Two runs finished together and the later push lost. **Self-heals** on the
next run. The watch only alerts after three failures in a row, so if you
see this named, look for a second cause in the log.

<a id="espn-unreachable"></a>
## espn-unreachable: "no route to the sports API"
ESPN, or GitHub's network to it, is down for every request.
1. Wait. **Self-heals**: past outages of this kind were short, and the pacer retries every 30 minutes.
2. After 6 hours, **Claude** checks ESPN from another network. If ESPN answers there, GitHub's runners are being blocked: rerun once, then open a ticket here.
3. After 24 hours, **Pat** decides whether to show a notice in the app (a small fix PR from **Claude**, merged with **Pat's yes**).

<a id="requests-refused"></a>
## requests-refused: "could not be fetched", HTTP 400/403/429
ESPN is refusing some requests: one league, one day or one kind of query. In September it refused ranged requests, and the build now falls back to one day at a time.
1. **Claude** reads the log to see which league and which query, then calls that URL by hand to confirm.
2. If one kind of query is refused (as in September), **Claude** opens a PR that asks a different way, such as by single days, fewer at a time or a different endpoint. Merging needs **Pat's yes**.
3. If it's rate limiting (429), **Claude** opens a PR to space requests out or cut the quick refresh to every hour. Merging needs **Pat's yes**.
4. If one league stays refused for more than a day, **Pat** decides: drop that league from the build for now (Claude's PR), or wait.

<a id="feed-truncated"></a>
## feed-truncated: "events for the single day … at the request ceiling"
A day returned as many games as the request limit allows, so some may be missing. **Claude** opens a PR to raise the limit or split the request. Merging needs **Pat's yes**.

<a id="league-vanished"></a>
## league-vanished: "collapsed between runs" or "looks like an upstream outage"
A league went from many games to none, or the file shrank by half. This is either an ESPN outage for that league or a real season end. In November it was MLB's off-season, and the refresh failed for nine days.
1. **Claude** checks the league's own site: is the season over, or is ESPN missing games?
2. If it's a real season end, **Claude** opens a PR that lets that league go empty. That's how #61 fixed November. Merging needs **Pat's yes**.
3. If it's an ESPN outage, wait. It **self-heals** when ESPN returns, and visitors keep the last good schedule meanwhile.

<a id="data-changed"></a>
## data-changed: games stuck before final, or finals with no score
Refreshes succeed, but ESPN changed what it sends, so our parser misreads it.
1. **Claude** saves one live ESPN response as a test fixture, finds the changed field and opens a fix PR with a test. Merging needs **Pat's yes**.
2. Until then, the app shows games as not final. If it's widespread, **Pat** can ask for a notice in the app.

<a id="refresh-not-running"></a>
## refresh-not-running: no recent runs at all
The pacer or Actions has stopped.
1. **Claude** starts "Refresh pacer" by hand (Actions, Run workflow). It's safe at any time.
2. If Actions is disabled for the repo, or a workflow was switched off, **Pat** turns it back on in the repo's Actions settings.

<a id="not-deployed"></a>
## not-deployed (the `stale-data` issue): the site serves an old file while refreshes succeed
Commits land on main but the site doesn't update.
1. **Claude** checks the latest deployment for main in Vercel and GitHub Pages.
2. If Vercel hit its Hobby limit of 100 deployments a day, it **self-heals** the next day. **Claude** can open a PR to slow the quick refresh. Merging needs **Pat's yes**.
3. If a Vercel setting or billing is the problem, **Pat** has to act in Vercel.

<a id="unknown"></a>
## unknown
**Claude** reads the failed run linked in the issue and adds a new section here once it's understood.

---

To check the alert still reaches you, run "Feed watch drill" by hand in
the Actions tab. The issue says it's a drill, and the pacer's next check
closes it within 15 minutes.
