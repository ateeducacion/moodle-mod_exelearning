// This file is part of Moodle - http://moodle.org/
//
// Moodle is free software: you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// Moodle is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License
// along with Moodle.  If not, see <http://www.gnu.org/licenses/>.

/**
 * The activity page's half of the SCORM bridge to the package frame.
 *
 * Injected inline by view.php so its message listener is in place before the package
 * frame loads. The frame runs in an opaque origin and cannot reach this page, so all it
 * can do is post its buffered SCORM data here. This relay validates every message and,
 * for accepted ones, makes the authenticated track.php request: the session key stays
 * on this page. It owns the saving from there on: one request at a time, the retries,
 * what is still unsaved when the page is left, and telling the package and the learner
 * what became of it.
 *
 * Validation (defence in depth: track.php validates and clamps again, server-side):
 *   - event.source === iframe.contentWindow (window identity, the primary anchor:
 *     no other window can forge it, and an opaque origin has no useful event.origin);
 *   - type === 'scorm' and action in the closed list {ready, location, hold, track};
 *   - a per-view nonce on all of them but 'ready';
 *   - the payload shape (cmi is an object).
 * Unknown or invalid messages are ignored silently.
 *
 * Exposed two ways from a single body: window.exeScormBridge (browser bootstrap) and
 * module.exports (Vitest).
 */
(function () {
    'use strict';

    // A save that track.php did not confirm is tried again this many times, this far apart.
    var RETRIES = 3;
    var RETRY_DELAY = 5000;
    // How long a save may wait for its answer before it is taken as failed: one that
    // never answers would otherwise hold back every later save.
    var REQUEST_TIMEOUT = 30000;
    // Bytes a beacon may carry: browsers refuse more than 64 KiB, counted over every
    // beacon still pending, so some room is left.
    var BEACON_LIMIT = 60 * 1024;
    // How often, at most, Moodle is told the learner is still in the package.
    var TOUCH_INTERVAL = 60000;
    // Answers of track.php that recorded nothing and that no retry changes.
    var REFUSALS = ['maxattemptsreached', 'attemptdeleted'];
    // How long "saved" stays on screen after a failure that was told.
    var SAVED_SHOWN = 10000;

    /**
     * Whether a payload is a child -> parent score message (shape only).
     *
     * @param {*} data The event.data value.
     * @returns {boolean} True for {type:'scorm', action:'track', cmi:{...}}.
     */
    function isTrackMessage(data) {
        return !!data && data.type === 'scorm' && data.action === 'track'
            && !!data.cmi && typeof data.cmi === 'object' && !Array.isArray(data.cmi);
    }

    /**
     * Whether a payload says which package page the frame is on (shape only).
     *
     * @param {*} data The event.data value.
     * @returns {boolean} True for {type:'scorm', action:'location', href:'...'}.
     */
    function isLocationMessage(data) {
        return !!data && data.type === 'scorm' && data.action === 'location' && typeof data.href === 'string';
    }

    /**
     * Whether a payload carries what the package wrote and has not committed (shape only).
     *
     * @param {*} data The event.data value.
     * @returns {boolean} True for {type:'scorm', action:'hold', cmi:{...}}.
     */
    function isHoldMessage(data) {
        return !!data && data.type === 'scorm' && data.action === 'hold'
            && !!data.cmi && typeof data.cmi === 'object' && !Array.isArray(data.cmi);
    }

    /**
     * Whether a payload is the child's readiness announcement.
     *
     * @param {*} data The event.data value.
     * @returns {boolean} True for {type:'scorm', action:'ready'}.
     */
    function isReadyMessage(data) {
        return !!data && data.type === 'scorm' && data.action === 'ready';
    }

    /**
     * Whether a 'track' message should be accepted: correct shape AND matching nonce.
     * Pure, so it can be unit-tested without a DOM. The caller is still responsible
     * for the window-identity check (which cannot be expressed on data alone).
     *
     * @param {*} data The event.data value.
     * @param {string} expectednonce The per-view nonce handed to the iframe.
     * @returns {boolean} True when the message is a valid, authenticated track message.
     */
    function acceptTrack(data, expectednonce) {
        // The !!expectednonce guard means an empty/undefined expected nonce can never
        // authenticate: otherwise a forged message that simply omits the field would
        // satisfy undefined === undefined and collapse the nonce factor.
        return isTrackMessage(data) && !!expectednonce && data.exelearningBridge === expectednonce;
    }

    /**
     * Create a relay bound to a config + (injectable) environment.
     *
     * @param {Object} config {iframeid, cmid, trackurl, session, sesskey, nonce,
     *     blockedid}; unsaved, the notice for the learner (its element id and its text
     *     by state: failed, saving, saved and each of REFUSALS); and what the visit
     *     resumes (DEC-193-01): contentbase (the address the package is served from),
     *     location (the package page the server remembers) and package (the package
     *     shown, sent back with every save).
     * @param {Object} [deps] {document, window, fetch, sendBeacon, xhr} for testing.
     * @returns {Object} {init, onMessage, flushBeacon, postTrack, acceptTrack, startWatchdog}.
     */
    function createRelay(config, deps) {
        config = config || {};
        deps = deps || {};
        var doc = deps.document || (typeof document !== 'undefined' ? document : null);
        var win = deps.window || (typeof window !== 'undefined' ? window : null);
        var fetchImpl = deps.fetch || (win && win.fetch ? win.fetch.bind(win) : null);
        var beacon = deps.sendBeacon
            || (win && win.navigator && win.navigator.sendBeacon
                ? win.navigator.sendBeacon.bind(win.navigator) : null);
        var xhrFactory = deps.xhr || function () { return new win.XMLHttpRequest(); };

        var iframeid = config.iframeid;
        var trackurl = config.trackurl;
        var cmid = config.cmid;
        var session = config.session;
        var sesskey = config.sesskey;
        var nonce = config.nonce;
        var blockedid = config.blockedid;
        var watchdogms = config.watchdogms || 8000;
        var gracems = config.gracems || 2500;
        // The newest payload that track.php has not confirmed, and the tries left for it.
        var pending = null;
        var sequence = 0;
        var retries = RETRIES;
        var retryTimer = null;
        // A final answer (recorded, ignored or refused) requires no retry.
        var settled = null;
        // The most recent write, normally followed by a commit within 500 ms.
        var held = null;
        var largeTimer = null;
        // Whether a save is waiting for its answer.
        var saving = false;
        // When Moodle last heard from this page. It has just served it.
        var touched = Date.now();
        var watchdog = null;
        var sawready = false;

        function iframe() { return doc ? doc.getElementById(iframeid) : null; }

        // Watchdog: if the script in the frame never announces 'ready' (an environment
        // that cannot serve an opaque frame, like a PHP-WASM service worker that does not
        // control opaque subframes, so the frame's URL ends in a 404), show the "blocked
        // by security configuration" notice. The package is never shown same-origin
        // instead.
        function showBlocked() {
            var b = (doc && blockedid) ? doc.getElementById(blockedid) : null;
            if (b) { b.style.display = ''; }
            var fr = iframe();
            if (fr) { fr.style.display = 'none'; }
        }
        // Decide between two timing signals so the notice never sits behind a long blank
        // wait. The iframe element fires 'load' even when its navigation ended in an error
        // page (e.g. the 404 above), so once it has loaded we only grant a short grace for
        // the shim to handshake; if 'load' never fires we still fall back to watchdogms.
        function armBlockedTimer(ms) {
            if (!win || !win.setTimeout) { return null; }
            return win.setTimeout(function () { if (!sawready) { showBlocked(); } }, ms);
        }
        function startWatchdog() {
            if (!win || !win.setTimeout || !blockedid) { return; }
            watchdog = armBlockedTimer(watchdogms);
            // Faster, load-driven path. The iframe may not be parsed yet when this relay
            // runs inline (it is injected before the iframe element), so attach now if it
            // exists, otherwise once the DOM is ready.
            var onload = function () { if (!sawready) { armBlockedTimer(gracems); } };
            var attach = function () {
                var fr = iframe();
                if (fr && fr.addEventListener) { fr.addEventListener('load', onload, false); return true; }
                return false;
            };
            if (!attach() && doc && doc.addEventListener) {
                doc.addEventListener('DOMContentLoaded', attach, false);
            }
        }
        function clearWatchdog() {
            sawready = true;
            if (watchdog && win && win.clearTimeout) { win.clearTimeout(watchdog); watchdog = null; }
            // A slow load is not a blocked one: the notice may be up already.
            var b = (doc && blockedid) ? doc.getElementById(blockedid) : null;
            if (b) { b.style.display = 'none'; }
            var fr = iframe();
            if (fr && fr.style) { fr.style.display = ''; }
        }

        function buildBody(cmi, itemscores, answered, answeredat) {
            // Who the save is for (the activity, the viewer's attempt, the session key)
            // is this page's; only the CMI buffer and the per-iDevice scores come from
            // the frame. The session key travels in the body, never in the query string
            // (SEC-04): track.php validates it with require_body_sesskey().
            // Structured clones can contain cycles or BigInt. A malformed message
            // must not replace the last valid result.
            try {
                return JSON.stringify({
                    id: cmid,
                    session: session,
                    view: nonce,
                    sesskey: sesskey,
                    cmi: cmi,
                    itemscores: itemscores || {},
                    // iDevices answered this visit (issue 2481); undefined keeps them all.
                    answered: Array.isArray(answered) ? answered : undefined,
                    // When each was answered, and the package this page shows (DEC-193-01).
                    answeredat: answeredat && typeof answeredat === 'object' ? answeredat : undefined,
                    package: config.package
                });
            } catch (e) { return null; }
        }

        // What read() makes of the answer, or 'failed' without one. A request that has not
        // answered in time is cancelled and taken as failed.
        function post(body, read) {
            var abort = win && typeof win.AbortController === 'function' ? new win.AbortController() : null;
            var limit = abort ? win.setTimeout(function () { abort.abort(); }, REQUEST_TIMEOUT) : null;
            // Not kept alive: the browser refuses a kept-alive body over 64 KiB, and a
            // save cancelled by leaving the page is still pending for flushBeacon().
            return fetchImpl(trackurl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: body,
                credentials: 'same-origin',
                signal: abort ? abort.signal : undefined
            }).then(function (response) {
                // The limit covers reading the answer too.
                return response.text().then(function (text) { return read(response, text); });
            }).then(function (result) {
                if (limit) { win.clearTimeout(limit); }
                return result;
            }, function () {
                if (limit) { win.clearTimeout(limit); }
                return 'failed';
            });
        }

        // A Moodle AJAX error can arrive as HTTP 200. Only a response naming
        // an attempt proves persistence, even if the gradebook rejected it.
        // Preview and ungraded activities acknowledge without recording.
        function outcome(response, text) {
            var answer;
            try { answer = JSON.parse(text); } catch (e) { return 'failed'; }
            if (!answer || typeof answer.ok !== 'boolean') { return 'failed'; }
            if (REFUSALS.indexOf(answer.error) !== -1) { return answer.error; }
            if (!response.ok || answer.error) { return 'failed'; }
            if (answer.ok && (answer.noop === true || answer.mode === 'preview')) { return 'ignored'; }
            return Number.isInteger(answer.attempt) && answer.attempt > 0 ? 'recorded' : 'failed';
        }

        // Keep fast saves quiet. Announce slow saves, failures and the outcome of a retry.
        var unsaved = config.unsaved || {};
        var telling = '';
        var noticeTimer = null;
        function tell(state) {
            // Written again, the same text would be read out again.
            if (telling === state) { return; }
            if (noticeTimer) { win.clearTimeout(noticeTimer); noticeTimer = null; }
            telling = state;
            var box = doc && unsaved.id ? doc.getElementById(unsaved.id) : null;
            if (!box) { return; }
            box.style.display = state ? '' : 'none';
            if (!state) { return; }
            box.classList.toggle('alert-success', state === 'saved');
            box.classList.toggle('alert-warning', state !== 'saved');
            box.querySelector('span').textContent = unsaved[state] || '';
            var button = box.querySelector('button');
            var focused = button.ownerDocument.activeElement === button;
            var useful = state === 'failed' || (focused && state === 'saving');
            button.style.display = useful ? '' : 'none';
            button.setAttribute('aria-disabled', String(state === 'saving'));
            button.onclick = state === 'failed' ? function () { tell('saving'); resend(); } : null;
            // The button is gone: the keyboard goes back to where the learner works.
            if (focused && !useful && iframe()) { iframe().focus(); }
            if (state === 'saved') {
                noticeTimer = win.setTimeout(function () { tell(''); }, SAVED_SHOWN);
            }
        }

        // A successful synchronous commit means the relay accepted it.
        function retry() {
            if (retries > 0 && !retryTimer && win && win.setTimeout) {
                retries--;
                retryTimer = win.setTimeout(function () { retryTimer = null; save(); }, RETRY_DELAY);
            }
        }

        // Each buffer contains the complete state, so a newer one can safely
        // supersede an earlier one. Keep its sequence across retries, including
        // a pagehide beacon racing an ordinary request from this view.
        function enqueue(body) {
            if (body === pending) { return; }
            pending = body;
            sequence++;
            retries = RETRIES;
        }

        function requestBody(body, order) {
            var data = JSON.parse(body);
            data.sequence = order;
            return JSON.stringify(data);
        }

        function queueHeld() {
            if (held && (pending || held !== settled)) { enqueue(held); }
            held = null;
        }

        function resend() {
            retries = RETRIES;
            if (retryTimer) { win.clearTimeout(retryTimer); retryTimer = null; }
            save();
        }

        // At most one ordinary request in flight. A stale answer may advance
        // the queue, but must never confirm or reject a newer result.
        function save() {
            if (saving) { return; }
            queueHeld();
            var body = pending;
            if (!body) { return; }
            var sentSequence = sequence;
            saving = true;
            if (unsaved.id && !telling) {
                noticeTimer = win.setTimeout(function () { tell('saving'); }, 3000);
            }
            var answered;
            try { answered = post(requestBody(body, sentSequence), outcome); } catch (e) { answered = Promise.resolve('failed'); }
            answered.then(function (result) {
                saving = false;
                if (noticeTimer) { win.clearTimeout(noticeTimer); noticeTimer = null; }
                queueHeld();
                if (sequence !== sentSequence) { save(); return; }
                if (result !== 'failed') {
                    settled = body;
                    pending = null;
                }
                if (result === 'ignored') { tell(''); return; }
                var saved = result === 'recorded';
                toFrame({ type: 'scorm', action: 'saved', ok: saved });
                if (saved) {
                    if (telling) { tell('saved'); }
                } else if (result === 'failed') {
                    if (!retries || telling) { tell('failed'); }
                    retry();
                } else {
                    tell(result);
                }
            });
        }

        function postTrack(cmi, itemscores, answered, flush, answeredat) {
            var body = buildBody(cmi, itemscores, answered, answeredat);
            if (!body) { return; }
            held = null;
            if (!pending && body === settled) { return; }
            if (telling === 'saved') { tell(''); }
            if (body === pending) {
                // An explicit commit retries immediately, including after automatic retries ran out.
                if (flush === true && !saving) {
                    if (retryTimer) { win.clearTimeout(retryTimer); retryTimer = null; }
                    save();
                }
                return;
            }
            enqueue(body);
            resend();
        }

        // The package page the learner is on, for their next visit to open on
        // (DEC-193-01). The page cannot read the address of a frame without an origin,
        // so each package page says where it is; what follows the address the package
        // is served from names the page. One request at a time keeps writes ordered.
        var contentbase = config.contentbase;
        var lastLocation = config.location || 'index.html';
        var locating = false, locationTries = 0, locationTimer = null;
        // Whether the server answered for the position: it stored it, or no retry would
        // change its answer (not a page of the package, a preview).
        function located(response, text) {
            if (!response.ok) { return false; }
            try {
                var answer = JSON.parse(text);
                return !!answer && ['stored', 'invalid', 'ignored'].indexOf(answer.location) !== -1;
            } catch (e) { return false; }
        }
        function sendLocation() {
            if (locating || !fetchImpl) { return; }
            var path = lastLocation;
            locating = true;
            var answered;
            try {
                answered = post(JSON.stringify({ id: cmid, sesskey: sesskey, cmi: {}, location: path }), located);
            } catch (e) { answered = Promise.resolve('failed'); }
            answered.then(function (result) {
                locating = false;
                if (path !== lastLocation) { sendLocation(); return; }
                if (result !== true && locationTries > 0 && win && win.setTimeout) {
                    locationTries--;
                    locationTimer = win.setTimeout(function () {
                        locationTimer = null;
                        if (path === lastLocation) { sendLocation(); }
                    }, RETRY_DELAY);
                }
            });
        }
        function reportLocation(href) {
            if (!contentbase || href.indexOf(contentbase) !== 0) { return; }
            var path;
            try {
                path = decodeURIComponent(href.slice(contentbase.length).split(/[?#]/)[0]) || 'index.html';
            } catch (e) { return; }
            if (path === lastLocation) { return; }
            lastLocation = path;
            // The new page gets its own tries, and the old one's no longer matter.
            locationTries = RETRIES;
            if (locationTimer) { win.clearTimeout(locationTimer); locationTimer = null; }
            sendLocation();
        }

        // A beacon is best effort. Keep the payload pending until an ordinary
        // request confirms it, including after back-forward cache restoration.
        function flushBeacon() {
            queueHeld();
            if (!pending) { return; }
            var body = requestBody(pending, sequence);
            try {
                var blob = new Blob([body], { type: 'application/json' });
                if (beacon && blob.size <= BEACON_LIMIT && beacon(trackurl, blob)) { return; }
                var xhr = xhrFactory();
                xhr.open('POST', trackurl, false);
                xhr.setRequestHeader('Content-Type', 'application/json');
                xhr.send(body);
            } catch (e) {
                // Browsers can refuse synchronous requests during dismissal.
            }
        }

        // The frame reads the package with its grant and no session cookie, so moving
        // through the pages of a package does not keep the Moodle session alive as it
        // does same-origin. A commit with no data does: track.php checks the session and
        // records nothing. Without it a learner who reads for longer than the session
        // lasts would find their next answer refused.
        function touch() {
            var now = Date.now();
            if (!fetchImpl || now - touched < TOUCH_INTERVAL) { return; }
            touched = now;
            try {
                post(JSON.stringify({ id: cmid, session: session, sesskey: sesskey, cmi: {} }), outcome);
            } catch (e) { /* ignore */ }
        }

        function toFrame(message) {
            try { iframe().contentWindow.postMessage(message, '*'); } catch (e) { /* The frame is gone. */ }
        }

        function onMessage(e) {
            var fr = iframe();
            // Window identity (primary anchor). The explicit contentWindow check rejects
            // the degenerate null === null match if the frame is present but not navigable.
            if (!fr || !fr.contentWindow || e.source !== fr.contentWindow) { return; }
            var data = e.data;
            if (isReadyMessage(data)) {
                clearWatchdog();   // The frame is alive.
                touch();           // And so is the learner: every page of a package says ready.
                toFrame({ type: 'scorm', action: 'config', nonce: nonce });
                return;
            }
            // From here on: a known action, its shape, and the nonce of this view.
            if (isLocationMessage(data) && !!nonce && data.exelearningBridge === nonce) {
                reportLocation(data.href);
                return;
            }
            if (isHoldMessage(data) && !!nonce && data.exelearningBridge === nonce) {
                var body = buildBody(data.cmi, data.itemscores, data.answered, data.answeredat);
                if (!body) { return; }
                if (telling === 'saved' && body !== settled) { tell(''); }
                held = body;
                // Large buffers cannot rely on a beacon. Give a burst of writes
                // one turn to settle, then start a normal save while still active.
                // A UTF-16 code unit takes at most three UTF-8 bytes. Leave room
                // for the next sequence field before measuring the exact request.
                var raw = data.cmi['cmi.core.score.raw'] ?? data.cmi['cmi.score.raw'];
                if (raw != null && raw !== '' && !largeTimer && !saving && body !== settled && body !== pending
                        && body.length > BEACON_LIMIT / 4
                        && new Blob([requestBody(body, sequence + 1)]).size > BEACON_LIMIT) {
                    largeTimer = win.setTimeout(function () {
                        largeTimer = null;
                        if (held) { save(); }
                    }, 0);
                }
                return;
            }
            if (!acceptTrack(data, nonce)) { return; }
            postTrack(data.cmi, data.itemscores, data.answered, data.flush, data.answeredat);
        }

        function init() {
            if (doc && doc.addEventListener) {
                // Start an ordinary save while the page is still alive. This also
                // works for buffers too large for sendBeacon or keepalive.
                doc.addEventListener('visibilitychange', function () {
                    if (doc.visibilityState === 'hidden') { resend(); }
                });
            }
            if (win && win.addEventListener) {
                win.addEventListener('message', onMessage, false);
                win.addEventListener('pagehide', flushBeacon, false);
                // The retries cover a hiccup. After a longer cut the result would wait
                // for the page to be left: send it when the connection is back.
                win.addEventListener('online', resend, false);
                // Back from the back-forward cache: a beacon the browser took on leaving
                // is no proof the server stored it, so what was still pending goes again.
                win.addEventListener('pageshow', function (event) {
                    if (event && event.persisted) { resend(); }
                }, false);
            }
            startWatchdog();
        }

        return {
            init: init,
            onMessage: onMessage,
            flushBeacon: flushBeacon,
            postTrack: postTrack,
            acceptTrack: acceptTrack,
            startWatchdog: startWatchdog
        };
    }

    /**
     * Bootstrap: create a relay from config and start listening.
     *
     * @param {Object} config See createRelay.
     * @returns {Object} The relay instance.
     */
    function init(config) {
        var relay = createRelay(config);
        relay.init();
        return relay;
    }

    var exp = {
        isTrackMessage: isTrackMessage,
        isReadyMessage: isReadyMessage,
        acceptTrack: acceptTrack,
        createRelay: createRelay,
        init: init
    };
    // Test runner (Vitest/Node) consumes module.exports.
    if (typeof module !== 'undefined' && module.exports) { module.exports = exp; }
    // Browser bootstrap (view.php) consumes window.exeScormBridge.
    if (typeof window !== 'undefined') { window.exeScormBridge = exp; }
})();
