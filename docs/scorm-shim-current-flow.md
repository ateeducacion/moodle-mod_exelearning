# SCORM 1.2 tracking flow

The plugin supplies a synchronous `window.API` inside each package page. The package
frame has no origin and cannot reach the Moodle page, so each page of a package builds
its own API and hands what it buffers to the Moodle page, which saves it. Browser
tracking uses SCORM 1.2 only; the mobile service enters the same server ingestion
pipeline (DEC-122-01).

## Package and host runtime

`package_manager::extract_stored()` installs the plugin's complete runtime pair,
regardless of which runtime the uploaded archive contained (DEC-105-01).
`assets/scorm/SOURCE` identifies the immutable upstream commit, version stamp and
both file digests. The runtime is generated with upstream's exporter assembler,
without local changes.

`scorm_injector::inject()` loads that pair once and opens
`exeScorm12.session.open({ ownsLifecycle: false })` (DEC-105-02). It removes an
uploaded SCORM export's `loadPage()` body handler and `exe-scorm`/`exe-scorm12`
classes. This keeps a package page from finishing the session the plugin runs.
The frame keeps the permissions documented in [TRACKING](TRACKING.md).

## Browser to gradebook

1. Each package page creates the API from `libs/scorm_tracker.js`
   (`libs/exe_scorm_bridge.js`, the first scripts the injector puts in the page) and
   announces itself to the Moodle page, whose relay (`js/scorm_bridge_relay.js`)
   answers with the nonce its messages must carry. The session token that groups all
   commits of an attempt is `view.php`'s; it stays in the Moodle page with the session
   key. When the learner's latest attempt is unfinished, `view.php` reuses its token,
   and the state that attempt left behind reaches the first package page in the name
   of the frame's window (DEC-193-01).
2. `LMSSetValue` buffers CMI fields. On `cmi.suspend_data`, the tracker captures
   per-iDevice scores by stable objectid while the scoring page is available.
3. Versioned `exe12/1` records carry their objectids directly. Legacy records use
   the current iframe DOM to resolve page-local positions, with stale-slot guards.
   Non-evaluable records and empty score fields do not create per-item grades.
4. Nothing is sent until the learner interacts with an iDevice and a score is then
   written on that page, so the load-time 0 seeds never create an attempt. From then
   on, the shim passes complete buffers to the parent. An explicit commit after
   a write requests an immediate save. Without a new write, `LMSCommit`
   sends nothing. The relay retries failed saves. Critical writes trigger a
   500 ms autocommit. The relay starts large scored writes earlier, saves
   pending data when hidden and checks the response before reporting a
   recorded result. See
   [ordering, confirmation and retry limits](TRACKING.md#the-bridge).
5. `track.php` checks login, activity permissions and the session key from
   the JSON body. Under the Moodle session lock, `tracking_endpoint::commit()`
   orders retries from this view and calls `track::ingest()`. The mobile
   `save_track` service calls that same scoring code directly.
6. The service acknowledges preview and ungraded activity requests without writes
   (DEC-0-06, DEC-126-01). Scored work is serialized per activity/user, constrained
   by the attempt limit, clamped and filtered to registered objectids.
7. Per-item attempts are recorded for the iDevices listed in `answered` (every
   reported one when the key is absent); the overall is recomputed from all reported
   item scores and their weights, where a load seed counts 0 (see
   [TRACKING](TRACKING.md)). PERITEM publishes only itemnumber 1..N; OVERALL
   publishes only itemnumber 0. Completion and lifecycle events follow the shared
   ingestion result.

## Boundaries

Navigation inside the frame keeps the suspend data and the accumulated scores: each
page's API takes them over from the one before, through the name of the frame's
window. Reloading the entire Moodle viewer rebuilds them. While the learner's latest
attempt is unfinished, the viewer starts the frame with that attempt's
`cmi.suspend_data`, `cmi.core.lesson_status` and results by objectid, keeps its session
token for the relay, and opens the frame on the package page they left (DEC-193-01; see
[TRACKING](TRACKING.md)). Otherwise it starts a fresh session token and CMI buffer.
Only results are restored: an iDevice does not redraw the answers given earlier.
Attempts and published grades already stored in Moodle remain intact.

The plugin overall uses the **reported** item map. It does not publish a zero for
an untouched iDevice or derive a package-wide denominator from browser statements.
Upstream's runtime counts registered, untouched evaluable activities as zero once
another activity has a score, so partial totals can differ. For example, 50% on a
60-weight item with its 40-weight peer untouched is 50 in the plugin and 30 in the
runtime. A package-wide plugin denominator requires author-owned weights parsed
from `content.xml`; see [GRADEBOOK](GRADEBOOK.md).

Runtime replacement does not rewrite the `common.js` or iDevice scripts embedded
in older packages. Upstream producer fixes require content exported with the
corrected eXeLearning version.

New work while grading is disabled cannot satisfy status completion because no
attempt is recorded. Historical attempts remain available to completion, and
historical `gradable = 0` rows remain excluded from grades and attempt limits.
