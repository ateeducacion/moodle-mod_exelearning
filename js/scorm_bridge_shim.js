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
 * Injected before the SCO by scorm_injector. The opaque frame exposes
 * window.API synchronously. A ready/config exchange binds score messages
 * to this view. Only the parent relay has a sesskey and talks to track.php.
 *
 * Web storage, which throws in an opaque origin and which several eXeLearning scripts
 * read as they load, is not this script's: the external-media child, which every package
 * page loads first (libs/exe-external-media-child.min.js), gives the page one in memory.
 *
 * Exposed two ways from a single body: window.exeScormBridgeShim (browser, with an
 * auto-boot that is a no-op outside an opaque sandbox) and module.exports (Vitest).
 */
(function () {
    'use strict';

    /**
     * Detect whether the current window is a sandboxed, opaque-origin document
     * (secure mode). Opaque origins serialize to the string "null"; as a secondary
     * probe, web storage access throws a SecurityError (ONLY that — a QuotaExceededError
     * or a disabled-storage policy in a real same-origin iframe must not count). Either
     * signal means "activate".
     *
     * @param {Window} win The window to test (default: the global window).
     * @returns {boolean} True when running in an opaque sandbox.
     */
    function isSandboxedOpaque(win) {
        win = win || (typeof window !== 'undefined' ? window : null);
        if (!win) { return false; }
        try {
            if (win.origin === 'null' || (win.location && win.location.origin === 'null')) { return true; }
        } catch (e) { return true; }
        try {
            var probe = '__exeprobe__';
            win.localStorage.setItem(probe, '1');
            win.localStorage.removeItem(probe);
        } catch (e2) {
            // Storage quotas can also fail in an ordinary document.
            return !!(e2 && e2.name === 'SecurityError');
        }
        return false;
    }

    /**
     * Whether a postMessage payload is a recognised parent -> child control message.
     *
     * @param {*} data The event.data value.
     * @returns {boolean} True for a {type:'scorm', action:'config'} message.
     */
    function isParentMessage(data) {
        return !!data && data.type === 'scorm' && data.action === 'config'
            && typeof data.nonce === 'string' && data.nonce.length > 0;
    }

    /**
     * Whether a postMessage payload says what became of a commit.
     *
     * @param {*} data The event.data value.
     * @returns {boolean} True for a {type:'scorm', action:'saved'} message.
     */
    function isOutcomeMessage(data) {
        return !!data && data.type === 'scorm' && data.action === 'saved' && typeof data.ok === 'boolean';
    }

    // Marks a window name as holding the state of an attempt.
    var STATE = 'exelearning-scorm:';

    /**
     * The attempt state the package page before this one left in the frame.
     *
     * Each page of a package is a new document, and here that means a new tracker: what
     * the learner did on the pages before would be gone, and the server would grade the
     * package on its last page alone. A document without an origin has no storage, and
     * asking the Moodle page takes longer than the package takes to read its data. The
     * name of the window is the one thing the frame keeps from page to page and that a
     * script can read at once. The package can read and change it, as it can call the
     * API; the server validates what arrives either way. Only the first line of the name
     * is this one's: the external-media child keeps the storage of the package after it.
     *
     * @param {Window} win The iframe window.
     * @returns {Object|null} The state for the tracker, or null when there is none.
     */
    function readState(win) {
        try {
            var name = String(win.name || '').split('\n')[0];
            var state = name.indexOf(STATE) === 0 ? JSON.parse(name.slice(STATE.length)) : null;
            return state && typeof state === 'object' ? state : null;
        } catch (e) { return null; }
    }

    /**
     * Wire the local window.API to the Moodle parent over postMessage. Requires
     * win.exeScormTracker (js/scorm_tracker.js) to be loaded first.
     *
     * @param {Window} win The (opaque-origin) iframe window.
     * @returns {Object|null} Handles for testing, or null if the tracker is missing.
     */
    function activate(win) {
        var tracker = win.exeScormTracker;
        if (!tracker) { return null; }

        var parentwin = win.parent;
        var nonce = null;
        var ready = false;
        var queue = [];

        function postToParent(msg) {
            try {
                parentwin.postMessage(msg, '*');
                return true;
            } catch (e) { return false; }
        }

        // Hand off only the score buffer. The parent supplies the activity,
        // attempt and credentials. An explicit commit requests a prompt retry.
        function send(msg) {
            msg.exelearningBridge = nonce;
            if (ready) { return postToParent(msg); }
            queue.push(msg);
            return true;
        }
        function scores(action, data, flush) {
            return send({
                type: 'scorm',
                action: action,
                cmi: data.cmi,
                itemscores: data.itemscores,
                answered: data.answered,
                answeredat: data.answeredat,
                flush: flush === true
            });
        }
        function transport(data, flush) { return scores('track', data, flush); }

        // What the page before this one left, or, on the first page of a visit that
        // continues an unfinished attempt, what view.php put there for it (DEC-193-01).
        var state = readState(win);
        var resume = (state && state.resume) || {};
        var instance = tracker.createScormApi({
            transport: transport,
            // Every score is handed over as it is written too: a message posted while the
            // Moodle page is going away reaches nobody, so if it is left before the
            // commit this is all it has to send.
            hold: function (data) { scores('hold', data); },
            cmi: resume.cmi,
            itemscores: resume.itemscores,
            // Resolve per-iDevice objectids from THIS document (same frame), not the
            // parent's iframe element.
            getScoringDocument: function () { return win.document; },
            state: state,
            // Leave the state for the next page of the package (see readState) each time
            // it changes. Not on the way out: a name written while the page is going
            // away is lost (Chromium 158 drops what pagehide writes).
            keep: function (state) {
                try {
                    win.name = String(win.name || '').replace(/^[^\n]*/, function () { return STATE + JSON.stringify(state); });
                } catch (e) { /* ignore */ }
            }
        });
        win.API = instance.api;

        function onMessage(e) {
            if (!parentwin || e.source !== parentwin) { return; }   // Only trust the hosting Moodle frame.
            var data = e.data;
            if (isOutcomeMessage(data)) { instance.saved(data.ok === true); return; }
            if (!isParentMessage(data)) { return; }
            nonce = data.nonce;
            ready = true;
            while (queue.length) {
                var m = queue.shift();
                m.exelearningBridge = nonce;
                postToParent(m);
            }
        }

        if (win.addEventListener) { win.addEventListener('message', onMessage, false); }
        // Announce readiness; the parent replies with the nonce.
        postToParent({ exelearningBridge: null, type: 'scorm', action: 'ready' });
        // Where the learner is, for their next visit to open on (DEC-193-01): the Moodle
        // page cannot read the address of a frame without an origin. It knows the grant
        // in it already, having made it.
        if (win.location && typeof win.location.href === 'string') {
            send({ type: 'scorm', action: 'location', href: win.location.href });
        }

        return {
            api: instance.api,
            transport: transport,
            onMessage: onMessage
        };
    }

    /**
     * Boot only in an opaque sandbox.
     *
     * @param {Window} win The window to boot in (default: the global window).
     * @returns {Object|null} The activate() handles when activated, else null.
     */
    function boot(win) {
        win = win || (typeof window !== 'undefined' ? window : null);
        if (!win || !isSandboxedOpaque(win)) { return null; }
        return activate(win);
    }

    var exp = {
        isSandboxedOpaque: isSandboxedOpaque,
        isParentMessage: isParentMessage,
        activate: activate,
        boot: boot
    };
    // Test runner (Vitest/Node) consumes module.exports.
    if (typeof module !== 'undefined' && module.exports) { module.exports = exp; }
    // Browser: expose for inspection and auto-boot (no-op outside an opaque sandbox).
    if (typeof window !== 'undefined') {
        window.exeScormBridgeShim = exp;
        boot(window);
    }
})();
