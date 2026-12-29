# Tracking — end-to-end pipeline and security model

> Canonical end-to-end map of how an eXeLearning iDevice score reaches the Moodle
> gradebook, and the server-side safeguards that bound what a hostile package or a forged
> request can do to a grade (they do not stop a learner from choosing their own score;
> see threat 1). This is the entry point; the two detailed docs
> stay authoritative for their slice:
> - `scorm-shim-current-flow.md` — the SCORM 1.2 shim as shipped today (step-by-step).
> - `tracking-architecture.md` — the single-channel architecture and the retired xAPI channel (DEC-122-01).
>
> Decision trail (Spanish ADRs): `research/decisiones/adr/` — DEC-0-03 (SCORM 1.2),
> DEC-0-06 (preview/grading), DEC-0-07 (attempts), DEC-0-08/DEC-25-01 (grade model),
> DEC-0-10 (completion), DEC-5-01 (objectid routing), DEC-6-01 (overall recompute),
> DEC-26-02 (single `ingest()` entry), DEC-34-01 (critical-bug audit).

## Pipeline

Published eXeLearning v4 iDevices report scores through the **pipwerks** SCORM 1.2
wrapper. The plugin supplies the `window.API` object those iDevices look for, then
funnels every channel into **one** server-side scoring method, `track::ingest()`.

```
 eXeLearning iDevice JS (pipwerks SCORM 1.2)         [inside the opaque-origin iframe]
        │  LMSSetValue / LMSCommit / LMSFinish
        ▼
 window.API shim          libs/exe_scorm_bridge.js + libs/scorm_tracker.js   (in the package page)
        │  buffers CMI pairs; on cmi.suspend_data, resolves each scored iDevice
        │  to its stable objectid from the page's own DOM (DEC-5-01)
        │  postMessage { exelearningBridge:<nonce>, type:'scorm', action:'track',
        │                cmi, itemscores, answered, answeredat }
        ▼
 relay                    js/scorm_bridge_relay.js   (inline in view.php, the Moodle page)
        │  takes a message only from the window of the package frame, with the nonce;
        │  adds the sesskey, which the package never sees
        │  POST { id:<cmid>, sesskey, session, view, sequence, package,
        │         cmi, itemscores, answered, answeredat }
        ▼
 track.php                (sesskey + capability; web/AJAX entry)
        │  required_param id (track.php:40) · decode body, then
        │  tracking_endpoint::require_body_sesskey (track.php:51) — the key is in the
        │  body, never the query string (SEC-04)
        │  require_login (track.php:57) · preview gate / require_capability (track.php:62-65)
        │  payload validation → tracking_endpoint::commit (web ordering)
        ▼
 track::ingest()          classes/local/track.php:59-233   ← SHARED scoring pipeline
        │  clamp+normalise score · filter to registered objectids · recompute overall
        │  resolve attempt · enforce maxattempt · route per-iDevice scores
        ▼
 attempts::record_item / aggregate_scaled    classes/local/attempts.php:223 / 279
        │  exelearning_attempt rows (flat, one per (exe,user,attempt,itemnumber))
        ▼
 grade_update('mod/exelearning', …)          track.php ingest:205 / apply_one:541
        │
        ├──► Moodle gradebook (grade_item / grade_grade)
        └──► completion_info::update_state()   track.php ingest:221-224  (DEC-0-10)
```

The **same** `track::ingest()` is reused by the `save_track` web service for the
mobile app (`classes/external/save_track.php:137`, DEC-26-02). The web service only
re-shapes its typed params into the `{cmi, session, itemscores}` payload
(`save_track.php:110-134`) and delegates; it never re-implements scoring. Web and WS
therefore **cannot diverge** on normalisation, objectid filtering, overall recompute,
clamping or the attempt cap — those live in one unit-tested place.

## The bridge

The package frame has no origin, so it cannot call `track.php` itself: it has no
`sesskey`, and its Content-Security-Policy lets it request nothing of the site but its
own files. Two scripts stand between the iDevices and the endpoint.

- **In the package page**, `libs/exe_scorm_bridge.js` (`js/scorm_bridge_shim.js`) builds
  the tracker of `libs/scorm_tracker.js` and gives it a transport that posts to the
  parent. Both files, and the external-media client
  `libs/exe-external-media-child.min.js`, are copied into every package when it is
  extracted; `package_manager::refresh_runtime()` replaces
  them, as it does the SCORM runtime, when the plugin ships newer ones, so a fix reaches
  the packages that exist already.
- **Each page of a package is a new document, with a new tracker.** The attempt has to go
  on from one to the next, or the server would grade the package on its last page alone.
  A document without an origin has no storage, so the tracker's state (the CMI values,
  the per-iDevice scores, which iDevices were answered) is kept in the name of the frame's
  window, under the prefix `exelearning-scorm:`, and written each time it changes: a name
  written while the page is going away is lost (Chromium drops what `pagehide` writes).
  It takes only the first line of the name. The external-media client keeps the web
  storage of the package on the next line only while following a local course
  link. It consumes that line as soon as the next document starts.
  The package can read and change it, as it can call the API; the server validates what
  arrives either way. A visit that continues an unfinished attempt starts the same way:
  `view.php` names the frame with the `cmi.suspend_data`, status and results by
  objectid that attempt left (`player_iframe::frame_name()`), because the package
  reads its data before the Moodle page could answer a message. The attempt's token is
  not in it: it stays in the Moodle page ([Resuming](#resuming-dec-193-01)).
- **In the Moodle page**, the relay checks the frame window, action and handshake
  nonce. It adds the activity, attempt token, package hash and session key to a
  web request. Only the parent has those credentials. Each score buffer contains
  all CMI values, item scores and answer times, including earlier pages. A newer
  buffer replaces a pending one. The relay sends one ordinary request at a time
  and reports only the latest result to the frame.
- **Timing.** The shim forwards each write as a `hold` once an attempt has
  started. The relay normally waits for `LMSCommit`, `LMSFinish` or the 500 ms
  autocommit. If a scored request exceeds the 60 KiB beacon limit, the relay
  starts an ordinary save at the end of the current burst of writes. It counts
  UTF-8 bytes including the sequence number.
  Hiding the Moodle page starts a save of pending or held data. On `pagehide`
  a beacon can also carry the latest unconfirmed result. If it is too large
  or the browser declines it, a synchronous request is a last resort that the
  browser may block. Restoring from the back-forward cache retries unconfirmed
  work. Neither a beacon nor page dismissal confirms delivery.
- **Ordering.** A retry carries the same sequence within the current view.
  After authentication, `tracking_endpoint::commit()` checks a receipt in
  the Moodle session under its write lock. The key binds the learner, activity,
  revision, attempt token and view. An exact duplicate of a recorded request
  gets its previous acknowledgement. Earlier sequences are ignored and
  conflicting data for the same sequence fails. Revoking the attempt takes
  precedence. The last 32 active views retain only a sequence, digest, attempt
  number and gradebook outcome. These receipts expire with the session or on
  eviction. They do not order different sessions or tabs. Existing per-user
  locking and answer times still govern concurrent visits. Mobile clients use
  the same scoring service directly without these web receipts.

  | Stage | Evidence |
  | --- | --- |
  | Handoff | `LMSCommit` synchronously returns `"true"` when the transport accepts the buffer. |
  | Recorded | A successful HTTP response includes a positive integer `attempt`, a boolean `ok` and no error. |
  | Overall grade | When Moodle updates the overall grade, `ok` reports whether `grade_update()` succeeded. |
  | Per-iDevice grades | The response does not report individual `grade_update()` results. A recorded attempt alone cannot confirm publication of every grade. |

  Preview and no-op responses never confirm a grade. Moodle can return HTTP
  200 for a session error, so the relay checks the response body. A failed
  recording sets `LMSGetLastError` to 101. The next recorded result clears it.
- **Learner feedback.** A save taking over three seconds shows a pending
  notice. An unanswered request times out after 30 seconds. Each new result
  gets three automatic retries five seconds apart. Reconnecting or committing
  a new write can retry sooner. Calling `LMSCommit` with no new write leaves
  the pending result with the relay. After failure the accessible notice
  (`#exelearning-unsaved`, also in fullscreen) offers a retry and reports its
  outcome. An attempt limit or deletion instead shows the reason immediately.
  Keep the viewer open during a connection outage. Closing the page before
  confirmation can still lose work. The relay keeps no offline copy on disk.
- **The relay keeps the Moodle session alive.** The frame reads its files with the grant,
  and `content.php` starts no session, so moving through the pages of a package does not
  renew the session as it does in a same-origin frame. Each page of the package reports `ready`,
  and on that the relay tells `track.php` the learner is there, once a minute at most,
  with a commit that carries no data: the endpoint checks the session and records
  nothing.
- If the frame has not reported (`ready`) eight seconds after the page started, or
  shortly after its own document loaded, the page shows a "blocked by security
  configuration" notice in its place; a frame that reports later, on a slow connection,
  takes the notice away again.

## Preview vs grading (DEC-0-06)

`?mode=preview` is honoured **only** when the caller holds
`moodle/course:manageactivities` (`track.php:51-52`). A regular student who appends
`?mode=preview` to the URL silently **falls back to grading**: `$ispreview` evaluates
to `false`, so `require_capability('mod/exelearning:savetrack')` runs
(`track.php:53-55`) and the submission is graded normally. Preview itself **never
persists**: `ingest()` returns before any gradebook write
(`classes/local/track.php:96-98`). The web service never previews — it hardcodes
`$ispreview = false` (`save_track.php:137`), so a WS caller cannot grade in preview.

## Attempt model (DEC-0-07)

- **One attempt per session token.** The shim stamps every auto-commit of a page
  view with a `session` token. `resolve_attempt_number()` reuses the attempt for a
  known token, else allocates `MAX(attempt)+1` (`classes/local/attempts.php:182-206`).
  `view.php` mints a new token (`random_string(20)`) unless the visit continues the
  learner's unfinished attempt, in which case it hands that attempt's token back
  (see [Resuming](#resuming-dec-193-01)).
- **An attempt starts when the learner answers.** The package's runtime seeds every
  gradable iDevice with a score of 0 as soon as a page loads, which is byte-identical
  to a real answer worth 0. The tracker therefore sends nothing until a score is
  written after a trusted interaction inside an iDevice of that same page
  (`js/scorm_tracker.js`, exelearning issue 2458): pointer, touch, key, click (the
  only event assistive technology sends) or input/change (dictation). Events a script
  dispatches are not trusted and never count. A window blur counts only when focus
  moved into an iframe, object or embed inside an iDevice (a click on a nested applet
  never reaches the page); switching tabs with an iDevice field focused does not.
  Opening or reviewing the activity creates no attempt, consumes no allowed attempt
  and changes no grade; a submitted 0 is still recorded like any other score.
- **Only answered iDevices get a per-iDevice row.** Once the attempt has started,
  the seed of every gradable iDevice the learner did not answer is still 0 in
  `cmi.suspend_data` (exelearning issue 2481). The tracker posts the full
  `itemscores` map plus `answered`, the objectids answered during this visit. A score
  write (`cmi.suspend_data`, `cmi.core.score.raw`, `cmi.core.lesson_status`) made
  after a trusted interaction on that page is attributed to the iDevice of the
  learner's last such interaction only, so clicking a question's text or opening a
  hint and then answering another iDevice names just the one answered; a genuine 0
  is still attributed. An iDevice whose captured score moved away from its seed
  counts as answered too. `ingest()` recomputes the overall from the full map (the
  attempt score the package computes: an unanswered iDevice counts 0 for this
  attempt) and writes rows with `itemnumber > 0` only for `answered`, whether the
  scores come from the map, an `exe12/` `cmi.suspend_data` or the legacy page-local
  fallback (a slot is matched through the objectid of the grade item it routes to).
  An unanswered iDevice keeps its previous grade, or stays empty. `answered` is
  filtered like `itemscores` (strings naming registered objectids, `> 1000` entries
  or a non-array name nothing). Without the key (the `save_track` web service, an
  older cached tracker) every scored iDevice is recorded as before.
- **Flat table.** `exelearning_attempt` holds one row per
  `(exelearningid, userid, attempt, itemnumber)`; `itemnumber=0` is the overall, `>0`
  is an iDevice (`db/install.xml:71-82`). `record_item()` upserts so repeated
  auto-commits in the same session refine the same row (`attempts.php:223-268`).
- **Aggregation across attempts** by `grademethod` (highest/average/first/last/lowest)
  in `aggregate_scaled()` (`attempts.php:279-311`), over **gradable rows only**: a row
  carrying `gradable = 0` never becomes a mark (DEC-124-03). Since DEC-126-01 nothing
  writes such a row — an ungraded activity records nothing — so the filter now covers
  only rows left by earlier versions and by restored backups.
- **Cap enforcement (DEC-0-07 phase 2).** When `maxattempt > 0` and a *fresh* session
  would exceed `count_user_attempts()` — which counts **gradable attempts only**, so work
  done while the activity was ungraded does not use up the learner's allowance
  (DEC-124-03, DEC-126-01) — `ingest()` returns
  `error => 'maxattemptsreached'` (`track.php` ingest at `classes/local/track.php:148-163`)
  and the endpoint replies **HTTP 409** (`track.php:70-72`) — a conflict, not a 500.
  The web service surfaces the same condition as a warning (`save_track.php:140-147`).

## Resuming (DEC-193-01)

`exelearning_resume` holds one row per learner and activity
(`classes/local/resume.php`). It keeps two independent things, both for learners
with `mod/exelearning:savetrack` in grading mode; a preview and the guest account
never read or write it.

- **The package page.** Each package page tells the Moodle page its address when it
  loads (a `location` message from `js/scorm_bridge_shim.js`): the frame has no
  origin, so the Moodle page cannot read where it is. The relay
  (`js/scorm_bridge_relay.js`) takes what follows the address the package is served
  from, strips the read grant and reports the package-relative path. `track.php`
  stores it only when it names one of the package's own pages (`index.html` or a
  page under `html/`) that exists at the current revision. That keeps out a
  traversal, an absolute URL and any other HTML file of the package (an attached
  resource, an iDevice template), which would reopen without the package menu. The
  next visit opens the iframe on that page, also when the activity is not graded. A gradebook
  deep link (`idevice` parameter) still lands on the front page, and a page removed
  by a package update falls back to it. The viewer is told the page the server
  remembers, so it reports the page a visit opens on when that is another one, and it
  sends a position the server did not take again while the learner stays on the page.
- **The unfinished attempt.** Inside the ingest lock, `track::ingest()` saves what
  the attempt left behind: the last `cmi.suspend_data` and the attempt's results by
  objectid. `resume::open_attempt()` offers them to the next visit while the attempt
  is the learner's latest, is **not finished**, and the activity still serves the
  package the state was produced on. The package is named by the content hash of its
  stored file, not by the activity's revision, which also moves when the settings are
  saved again or the runtime is refreshed with the same package. An attempt is finished when its
  status is final (`passed`, `failed`, `completed`) **and** every non-deleted
  gradable iDevice has a row in it. Both are needed because the package decides its
  status from the pages opened so far, so a multi-page package reports a final
  status after its first page. A finished attempt is never reopened, so a completed
  result cannot be lowered by a later visit. Finishing is recorded by the commit
  that finishes the attempt, which drops the package's state: it is not worked out
  again on a later visit, when the teacher may have added a gradable iDevice.

A visit that continues an attempt gets its session token, so commits land on the
same attempt and are not charged against `maxattempt`. The tracker starts with the
stored `cmi.suspend_data` and `cmi.core.lesson_status` in its buffer, which is what
the package runtime reads in `LMSInitialize` to restore its own results, and with
the stored results banked by objectid: they travel in the next commit (the overall
is recomputed from the full map) and act as seeds, so a restored iDevice counts as
answered again only when its score changes. The map is also what makes a legacy
payload safe to hand back: it names page-local slots, and the map says which iDevice
owns each entry. An attempt whose results are not known by objectid is not resumed.
Neither is one whose package was replaced or edited since: those slots may belong to
other iDevices in the new package, so that visit starts a new attempt. Every commit
names the package its viewer runs, and the state it leaves is stored under that name:
a viewer left open while the package is replaced cannot make the attempt resumable
on the new one.

Sharing the token means two viewers can be open on the same attempt, each started
with the results known when it loaded. `resume::with_held_scores()` therefore adds
to every commit the results the attempt already holds: the commit's own value stands
for an iDevice answered in its visit, the held one for any other. Without it the
viewer that loaded first would drop from the overall score what the other recorded
since. A viewer names every iDevice answered in it with each commit, so one left open
sends its earlier answers again: each answer travels with the time it was given
(`answeredat`, the browser's clock), and the held result stands when it is the later
one. Neither viewer's `cmi.suspend_data` knows what the other recorded, so the
payload stored can be behind the results. The tracker therefore ignores, for a
result the server holds, whatever the package writes before the learner touches the
page: that is the package restoring its payload, not an answer. A commit from a
viewer left open on an earlier attempt does not replace the latest attempt's state. Storing the state is an extra: if it fails, the commit is
recorded and graded as usual and a developer notice says why the attempt will not
be continued.

The learner sees a notice ("You are continuing attempt N") because the package draws
its activities unanswered again: iDevices do not redraw earlier answers, only the
results are kept. While attempts remain, the notice links to **Start a new
attempt**, a sesskey-protected action that drops the stored state (the attempt and
its results stay), remembers the attempt as given up, so a viewer still open on it
cannot make it resumable again, and redirects to the clean viewer URL. The action itself refuses
a learner with no attempts left, who could not start another.

Deleting an attempt in the attempts report (`attempts::delete_attempt()`) does clean
up here, under the learner's tracking lock: the state and the given-up marker of that
attempt go (the number of a deleted attempt is given out again, and its next holder
must not be taken for the attempt given up), the remembered page stays, and the
attempt's session tokens are revoked (`revokedtokens`: the latest 20 are listed and
every one is counted). A viewer still open on the deleted attempt would otherwise
record it again, under a new number, with everything it holds; its commits are refused
with `attemptdeleted` instead, and a fresh viewer starts a new attempt as usual. The
token `view.php` issues ends with the number of tokens revoked for the learner so far,
so the list rolling over does not make an old token valid again: a token that holds no
attempt and was issued before a revocation no longer listed is refused too, and a
reload gives its viewer a new one. Tokens without that number (viewers opened before
it existed, web service clients) are checked against the list only. Giving up an
attempt and every write to the row take the same lock, so the location and score
requests never both create it. A commit that cannot take the lock within its wait
records nothing and is answered `locktimeout` (HTTP 503 with `Retry-After`, or a
`save_track` warning): the viewer keeps the commit and sends it again.
The row is user data and follows the attempts through privacy export/deletion,
backup/restore (without the revoked tokens, which name sessions of this site), course
reset and instance deletion ([PRIVACY_BACKUP_FILES](PRIVACY_BACKUP_FILES.md)).

The viewer reports the page in its own request, one at a time so an older page never
arrives after a newer one. The answer says what became of it (`location`: `stored`,
`invalid` when it is not a page of the package, `ignored` for a preview or the
guest); anything else, including a Moodle error answered with HTTP 200, is sent again
a few times while the learner stays on that page. The times of answers come from the
learner's device, so none is taken as later than the server's own clock.

Within one web view, the server uses the sequence in each score request while
the [session receipt](#the-bridge) survives. A delayed request cannot overwrite a
newer acknowledged result from that view. Page reports use a separate queue.
Across views or after receipt expiry, each iDevice result is kept by its
`answeredat`, but the last commit processed determines the attempt's status,
CMI data and resume state. Activity completion follows that status.

Two viewers can continue the same attempt. A commit from the
viewer loaded earlier, processed after the other one finished the attempt, puts back
its status and its resume state: measured, activity completion went from 1 to 0 while
the grades stayed, until the learner finished the attempt again. When every page load
had an attempt of its own this could not happen, so the case comes with continuing
attempts; DEC-193-01 accepts it as a known limitation.

Making the server refuse such a commit needs a viewer id and a sequence number on every
request, checked under the learner's lock, with separate sequences for results and for
the page report. Across viewers it also needs a revision of the attempt that each viewer
sends back, so that one working from an older state cannot replace the status or the
resume state another one wrote since. The numbers must come from the trusted page that
sends the request, never from the package. This is left for its own change.

The `save_track` web service (mobile app) is unchanged: it keeps the session token
its caller sends.

## Security model — threats and mitigations

The package and the request are **not** trusted to assert identity, ownership, or a
final grade. The authenticated Moodle session (`$USER`) is the grading subject; the
server re-derives the overall and only routes to grade items it already knows.

What the server **cannot** check is the per-iDevice score itself. SCORM 1.2 grades on the
client: the iDevice computes the score in the learner's browser and reports it. Any
authenticated learner holding `mod/exelearning:savetrack` can therefore POST `track.php`
(or call `save_track`) with a valid sesskey and arbitrary `itemscores` for the registered
objectids, and get up to full marks on every item. Threats 1–3 bound the **range**
(clamping, registered items only) and threat 7/the attempt cap bound **who** and **how
often**; none of them bound **which value** the learner sends. This is the same accepted
risk as core `mod_scorm` and any client-graded SCORM player; use a server-graded activity
(e.g. `mod_quiz`) when that matters.

| # | Threat | Vector | Mitigation | Evidence (`file:line`) |
|---|--------|--------|------------|------------------------|
| 1 | Inflate the overall grade | Client posts a high `cmi.core.score.raw` | When an objectid map is present the server **recomputes** the overall from per-iDevice `itemscores` (weighted mean) and uses that, never the client overall (DEC-6-01). **Accepted risk:** the per-iDevice scores are themselves client-reported, so a learner who forges `itemscores` still gets the grade they send, within range (see above) | `classes/local/track.php:175-189`; recompute in `recompute_overall_pct()` `classes/local/track.php:308-328` |
| 2 | Skew the grade with unknown items | Inject extra/forged objectids into `itemscores` | Map is `array_filter`-ed to **registered** objectids before recompute (`registered_objectids()`); `apply_item_scores()` independently drops any objectid with no grade item | filter `classes/local/track.php:117-124`; `registered_objectids()` `:466-474`; drop in `apply_item_scores()` `:382-384` |
| 3 | Out-of-range CMI score (e.g. 150%) | `score.raw`/`score.max` or a `150%` in `cmi.suspend_data` | Overall normalised to grade scale then **clamped** to `[grademin, grademax]`; per-iDevice percentages clamped `0..100` before scaling | overall clamp `classes/local/track.php:89-93` & `:178`; suspend clamp `:272`; per-item clamp `apply_item_scores()` `:387` and `recompute_overall_pct()` `:317` |
| 4 | Oversized `itemscores` map (abuse/DoS) | Post thousands of entries | Map `> 1000` entries is dropped with a developer-level `debugging()` notice (a real package emits one entry per gradable iDevice) | `classes/local/track.php:104-112` |
| 5 | Grade another user | Spoof a userid in the payload | The payload carries no userid; `ingest()` is always called with `$USER->id` (web `track.php:66`, WS `save_track.php:137`) | `track.php:66`; `classes/external/save_track.php:137` |
| 6 | CSRF on the tracking endpoint | Cross-site POST to `track.php` | The session key is confirmed before any work. It is carried in the JSON body, not the query string, so access logs and proxies never record it (SEC-04) | `track.php:51`; `classes/local/tracking_endpoint.php` |
| 7 | Unauthorised save | Unauthenticated / unprivileged POST | `require_login($course,…,$cm)` then `require_capability('mod/exelearning:savetrack')` (preview path needs `moodle/course:manageactivities`); WS adds `validate_context()` + same capability | `track.php:46,49-55`; `save_track.php:105-107` |
| 8 | Malicious package reads or rewrites the Moodle page, navigates it or spams modals | iDevice JS tries `parent.document`, `top.location`, `alert()` | The frame's `sandbox` has no `allow-same-origin`: the package runs in an opaque origin, so `parent` and `top` are cross-origin windows it cannot read or script, and Moodle's cookies and storage are out of its reach. No `allow-top-navigation` and no `allow-modals` either. What it can do is post messages, and the two relays on the page take only the ones their contracts describe | `player_iframe::sandbox_tokens()`; `js/scorm_bridge_relay.js` |
| 9 | Status-only commit recorded as a real 0 | Mobile sends a status update with no score | `scoreraw` is nullable; omitting it skips `cmi.core.score.raw`, so `ingest()` no-ops instead of persisting a 0-score attempt (DEC-34-01 / B6) | `save_track.php:60-66,121-129`; no-op guard `classes/local/track.php:79-82` |
| 10 | Package file opened top-level, outside the iframe | Learner (or a link inside the package) opens a `content/` file URL directly | Every package file but a PDF is sent with a `Content-Security-Policy` whose `sandbox` directive gives the document the same opaque origin it has in the frame. The name does not say which files a browser opens as a document: Moodle reads the content of a file whose extension it does not know and may send it as HTML, through `pluginfile.php` and `content.php` alike: its script runs without the viewer's Moodle session. **Residual:** the grant in the URL, below | `player_iframe::content_headers()`; `exelearning_pluginfile()` in `lib.php` |

### Residual risk

The package frame carries `allow-scripts` without `allow-same-origin`, so a hostile package
is contained (threat 8), and a package document opened by its own URL is sandboxed by its
response header (threat 10). What is left:

- **Requests to Moodle from the package.** A frame without an origin can still send
  requests to the site that frames it, though it can never read the answer. The package's
  Content-Security-Policy therefore does not name the site as a source: every directive,
  `connect-src` and `form-action` included, names the package's own files
  (`…/mod/exelearning/content.php/`), and a script in the package cannot make such a
  request, whatever cookies the browser would send with it. Two things stay open. Navigation is outside a policy's
  reach: a link, or the frame taking itself to a Moodle address, is a GET as the viewer,
  which Moodle does not let change anything without the `sesskey`. And the Compatible
  profile admits any `https:` address for images, media and scripts, this site's included.
- **Embedded websites.** Only HTML resources in `content/resources/` omit
  `frame-ancestors`. Their opaque course parent cannot match `'self'`. Other sites
  can also frame those files if a valid grant or Moodle access permits it. The
  response sandbox, activity permissions and grant checks remain in effect.
- **The grant in the URL.** The package's files cannot depend on the session cookie
  (above), so they are served by `content.php`, which ignores cookies, with a grant in
  the URL (`\mod_exelearning\local\content_grant`): a core
  user key made for one viewer, one activity (the key's instance), one revision and one
  Moodle session (both in the key's script). Script in the package can read its own URL
  and send it anywhere, so the grant has to be taken as known to the package, and what
  it opens is the measure of the risk: the `content` area of that one activity at that
  one revision, read-only, as its viewer, until that session logs out and for at most
  two hours, with `mod/exelearning:view` checked again on every request. It is not a
  `core_files` key: `tokenpluginfile.php` refuses it, and no other file its viewer may
  read on the site is within its reach. It is not bound to an IP address (below).
  Being part of the path, it is also written to the web server's access log with every
  file the frame asks for: whoever reads that log holds the same grant, for as long as
  it lasts.
- **What the URL carries, and what it does not.** Its first path segment is the id of
  the key's row and the key's value, `{row}x{key}`. The row id is how `content.php`
  finds the key's script with one primary-key read before core checks the key; by
  itself it opens nothing. The session is in the script as a one-way mark, the first 32
  hexadecimal digits of the SHA-256 of its id: the session id is never stored, and
  neither it nor the mark is in the URL or reaches the package.
- **The grant ends with the session it was made in.** Logging out deletes the grants of
  that session (`db/events.php`: `content_grant::session_ended()` observes
  `\core\event\user_loggedout`) and leaves those of the user's other sessions and
  devices alone. A session that ends with no such event (it timed out, the browser was
  closed, an administrator ended it) deletes nothing: its page can no longer renew the
  grant, which runs out within two hours. The same holds for the grants an administrator
  made as themselves before logging in as another user in the same session: the event
  names the user they were logged in as.
- **The grant's limits reach the learner.** It expires between one and two hours after it
  is made. The activity page asks for more time five minutes before, over its own session
  (`js/content_grant_keeper.js`, `mod_exelearning_renew_content_grant`), and Moodle
  extends only the grant of the session that asks. So the frame's URL keeps working for
  as long as the page is open, the session lives, the learner may still view the
  activity and the revision is the published one. When Moodle will not extend it, or the
  grant ran out while the network was down, the page shows a notice with a link to
  reload; a file asked for with a dead grant gets a one-line `403` of the plugin's own,
  sandboxed, and never a Moodle page inside the frame.
- **Guests.** A guest, and a visitor who is not logged in on a front-page activity, has
  no account of their own for a grant to be made out to, and core's key login refuses
  guests. The page says so (`securemodeguest`) and shows no frame. The limit is core's,
  not the grant's: lifting it takes a verifier of the plugin's own in place of
  `require_user_key_login()`.
- **The score** is what the learner's browser says it is (threat 1).

#### Why the grant is not bound to an IP address

Core can bind a user key to the address it was made from (the fourth argument of
`get_user_key()`), which makes a URL replayed from elsewhere worthless. The grant does
not use it. What a replayed URL opens is already small, and the binding has a price:

| | Bound to the address | Not bound (what ships) |
| --- | --- | --- |
| A URL sent out by script in the package, replayed from another network | Opens nothing | Opens the `content` area of that one activity at that one revision, read-only, until the grant runs out |
| What the receiver gains | Nothing | The files of the package the script came in. Its author already has them. A third-party script the author included gains what it could already send out page by page from inside the frame, in bulk |
| The same replay from the viewer's own network (a school or campus behind one address) | Opens the same files | The same |
| A site behind a proxy that reports one address for everyone | The binding is void | The same |
| A phone moving between Wi-Fi and mobile data, a carrier or a school that sends requests out through several addresses, IPv4 and IPv6 used in turn, a privacy relay | Images and further pages fail with `403` until the Moodle page is reloaded, and what the package had not saved is lost | Nothing happens |
| Any other file of the viewer, any write, any session | Out of reach | Out of reach |

So the binding would buy one thing: script inside a package could not hand a third party
a short-lived, read-only way to download that same package. It would cost working
activities for learners whose address is not stable, with nothing on screen that says
why. Scope, expiry, the end of the session and the capability check on every request are
what bound the grant; the binding is not used.

What stays true without it, and is worth knowing: a grant that leaked lives until its
session logs out, or for as long as the page that renews it stays open plus at most two
hours; a package whose content must not leave the site should not include third-party
script, which no binding would stop from reading the pages it runs in. Adding the
binding is the fourth argument of `get_user_key()` in `content_grant::url()` and one
test (`test_a_grant_survives_a_change_of_address`).

Both the iframe (`player_iframe::sandbox_tokens()`) and the response CSP
(`player_iframe::content_security_policy()`) grant `allow-downloads`. The
download-source-file iDevice needs it to deliver the reconstructed ELPX
(exelearning/exelearning#2488). Browser controls still apply. The CSP also
allows `blob:` in `worker-src`. Otherwise that button's
fflate compression cannot start its workers, and in packages exported before
exelearning/exelearning#2489 it hangs at "Processing... 100%".

## Interactive video in the opaque frame

Ordinary videos play in their original slots. The trusted host clips the player to the
package iframe. A slot in a media message can only move the current player inside
that clip. The existing private port carries these updates separately from grades.

A provider's player cannot run in a document without an origin. The Interactive Video
iDevice is not changed for that. In the opaque frame the external-media child
(`libs/exe-external-media-child.min.js`) stands in for the YouTube IFrame API the iDevice
drives (`playVideo`, `pauseVideo`, `seekTo`, `getCurrentTime`, and the ready, state and
error events). When the learner starts the video, the child asks this page, over the media
half of the external-media bundle (`js/exe_external_media/`), to play it. The page
validates the provider and the id, builds the embed URL itself and mounts **one** player
over the frame, in the video area the iDevice gave it (runtime 1.2.0-rc.3, capability
`inline-slot-v2`). The question games that play YouTube are driven the same way. A video
with no place in the package plays in a panel beside the frame (`#exelearning-media`;
above it on a narrow screen), and the content says so. Playback events go back over the
same channel; the start link, the clock, the questions, scoring and SCORM stay in the
iDevice, as released. Until the learner starts the video nothing is requested from the
provider.

- **Learner input.** The attempt still starts only on trusted input inside an iDevice
  (above). The start link and the question are both inside the iDevice, so they count
  and are attributed to it; a press of the page's own Play or Close button is not input
  inside an iDevice and starts nothing.
- **What is graded** does not change: a video is a grade item when its author turned
  score saving on (`isScorm` 1 or 2), detected like any other iDevice
  (`classes/local/package.php`).
- **A payload without a score records nothing.** `ingest()` treats it as a no-op
  (threat 9): no attempt, no grade, and in particular no zero. Completion by watching
  alone is not a feature of this plugin.
- **Fullscreen** from the activity's button shows the stage: the frame, the player over
  it and the panel together, so a question in the package and the player it paused are
  both on screen. A game's own fullscreen button asks from inside the package, and the
  frame permits it for any origin (`allow="fullscreen *"`): a bare `fullscreen` names the
  origin of the frame's address, the package has none, and Firefox and Safari then
  refuse. The player is shown over the fullscreen frame, where the pointer does not reach
  it. The provider's own fullscreen button would cover the question: when the package
  pauses the video for one, the page leaves the player's fullscreen first.
- **A video that cannot be played.** The provider's error (removed, private, embedding
  not allowed) and a player that never answers both reach the iDevice as YouTube's own
  error event would. When the provider refuses the video for good, a player in the
  iDevice's video area is closed, so what the iDevice shows in its place is seen; the
  panel keeps the link to the provider's page. The page never waits for a player forever.
- **Other sources.** A video file of the package is played by the iDevice itself, in the
  frame, as before. A video of another provider (Mediateca EducaMadrid) is offered as an
  ordinary embed, played in its slot **without the iDevice's questions**, and the frame
  says so.
- **The iDevice's own request** for `https://www.youtube.com/iframe_api` is refused by the
  strict content CSP.

## What is, and is not, tech debt

The SCORM 1.2 `window.API` shim in the package frame is the compatibility
surface (DEC-0-03) that lets unmodified web exports report scores. It is
the only browser tracking channel since DEC-122-01.

The tech debt is the **serve-time HTML injection** into the extracted package:
`\mod_exelearning\local\scorm\scorm_injector::inject()`
and `\mod_exelearning\local\scorm\idevice_patch::patch()` (DEC-71-01), both applied by
`package_manager` at extraction. The former teacher-mode hider is gone: `view.php` now
appends the package's own `?exe-teacher=1` parameter instead. Those rewrite the package's
own HTML/JS and are tracked for upstream resolution by **DEC-34-02**
(serve-time transform) and **DEC-36-01** (plugin-side vs eXeLearning-upstream injections)
— `research/decisiones/adr/DEC-34-02-transformacion-en-servido.md` and
`research/decisiones/adr/DEC-36-01-inyecciones-scorm-teacher-mode-plugin-vs-upstream.md`.

## Observability events (DEC-68-01)

`track::ingest()` emits two **once-per-attempt** lifecycle events (it does **not** emit a
per-commit event — the shim autocommits ~every 500 ms, which is why **DEC-26-03** rejected
one):

- `\mod_exelearning\event\attempt_started` — on the commit that first creates the attempt.
- `\mod_exelearning\event\attempt_completed` — on the commit that first moves the attempt
  into a terminal status (`passed` / `failed` / `completed`); carries the server-recomputed
  overall `score` and the `status` in `other`.

Both fire from the single shared pipeline, so the web (`track.php`) and mobile (`save_track`,
DEC-26-02) paths produce the same signal. Preview, no-op (status-only) and over-cap commits
emit nothing. See `research/decisiones/adr/DEC-68-01-eventos-ciclo-de-vida-intento.md`.

## See also

- `docs/scorm-shim-current-flow.md` — shim internals and the endpoint step list.
- `docs/tracking-architecture.md` — the single-channel architecture (DEC-122-01).
- `docs/ELPX_PACKAGE.md` — how gradable iDevices are detected from the package.
- `docs/GRADEBOOK.md` — how detected iDevices become grade items and columns.
