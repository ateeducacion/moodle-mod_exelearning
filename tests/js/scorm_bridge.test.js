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

// Side-effect imports: each module exposes its API on a window.* global (and on
// module.exports). scorm_tracker must load before the shim (the shim calls
// window.exeScormTracker). globals (describe/it/expect/vi) come from vitest.config.mjs.
import '../../js/scorm_tracker.js';
import '../../js/scorm_bridge_shim.js';
import '../../js/scorm_bridge_relay.js';

const shim = window.exeScormBridgeShim;
const relay = window.exeScormBridge;

/**
 * Build a fake iframe window for the shim: captures messages posted to the parent
 * and the registered 'message' listener so a test can drive the handshake. Uses the
 * real (happy-dom) document so the shared tracker's objectid resolution works.
 */
function makeFakeWin(overrides = {}) {
    const postedToParent = [];
    const listeners = {};
    const win = {
        exeScormTracker: window.exeScormTracker,
        parent: { postMessage: (msg) => postedToParent.push(msg) },
        origin: 'null',
        document,
        addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
        postedToParent,
        listeners,
        ...overrides,
    };
    return win;
}

/** Deliver a message to the shim's registered onMessage listener. */
function deliver(win, event) {
    (win.listeners.message || []).forEach((fn) => fn(event));
}

/**
 * Activate the shim and replay a real learner click inside an iDevice. Since issue
 * 2458 the tracker holds every commit until the learner interacts, and the DOM cannot
 * dispatch trusted events, so the captured listener is called directly.
 */
function activateAnswered(win) {
    if (!document.querySelector('.idevice_node')) {
        document.body.innerHTML = '<div class="idevice_node" id="ide-x"><button>Check</button></div>';
    }
    const listeners = {};
    const spy = vi.spyOn(document, 'addEventListener').mockImplementation((type, fn) => { listeners[type] = fn; });
    try {
        shim.activate(win);
        win.API.LMSInitialize('');
    } finally {
        spy.mockRestore();
    }
    listeners.pointerdown({ isTrusted: true, target: document.querySelector('.idevice_node button, .idevice_node') });
}

describe('shim isSandboxedOpaque', () => {
    it('is true when the origin serializes to "null"', () => {
        expect(shim.isSandboxedOpaque({ origin: 'null' })).toBe(true);
    });

    it('is true when web storage access throws a SecurityError (opaque origin)', () => {
        const win = {
            origin: 'https://moodle.test',
            get localStorage() { throw new DOMException('blocked', 'SecurityError'); },
        };
        expect(shim.isSandboxedOpaque(win)).toBe(true);
    });

    it('is FALSE when storage throws a non-SecurityError in an ordinary document', () => {
        // A QuotaExceededError (or a disabled-storage policy) must NOT be mistaken for an
        // opaque origin, or the shim could activate without a parent relay.
        const quota = { origin: 'https://moodle.test', get localStorage() { throw new DOMException('full', 'QuotaExceededError'); } };
        expect(shim.isSandboxedOpaque(quota)).toBe(false);
        const generic = { origin: 'https://moodle.test', get localStorage() { throw new Error('nope'); } };
        expect(shim.isSandboxedOpaque(generic)).toBe(false);
    });

    it('is false for a same-origin window with working storage', () => {
        const win = { origin: 'https://moodle.test', localStorage: { setItem() {}, removeItem() {} } };
        expect(shim.isSandboxedOpaque(win)).toBe(false);
    });
});

describe('shim isParentMessage', () => {
    it('accepts config and rejects everything else', () => {
        expect(shim.isParentMessage({ type: 'scorm', action: 'config', nonce: 'N' })).toBe(true);
        expect(shim.isParentMessage({ type: 'scorm', action: 'config' })).toBe(false);
        expect(shim.isParentMessage({ type: 'scorm', action: 'config', nonce: '' })).toBe(false);
        expect(shim.isParentMessage({ type: 'scorm', action: 'ack' })).toBe(false);
        expect(shim.isParentMessage({ type: 'scorm', action: 'track' })).toBe(false);
        expect(shim.isParentMessage({ type: 'other', action: 'config' })).toBe(false);
        expect(shim.isParentMessage(null)).toBe(false);
    });
});

describe('shim activate (handshake + transport)', () => {
    it('announces ready, then defines window.API', () => {
        const win = makeFakeWin();
        const handles = shim.activate(win);
        expect(handles).not.toBeNull();
        expect(win.API).toBe(handles.api);
        expect(win.postedToParent[0]).toEqual({ exelearningBridge: null, type: 'scorm', action: 'ready' });
    });

    it('queues scores until config arrives, then flushes them stamped with the nonce', () => {
        const win = makeFakeWin();
        activateAnswered(win);
        // Score before the handshake completes: must be queued, not posted yet.
        win.API.LMSSetValue('cmi.core.score.raw', '80');
        win.API.LMSCommit();
        expect(win.postedToParent.filter((m) => m.action === 'track')).toHaveLength(0);
        // Parent replies with the nonce -> queued track message is flushed.
        deliver(win, { source: win.parent, data: { type: 'scorm', action: 'config', nonce: 'N1' } });
        const tracks = win.postedToParent.filter((m) => m.action === 'track');
        expect(tracks).toHaveLength(1);
        expect(tracks[0].exelearningBridge).toBe('N1');
        expect(tracks[0].cmi['cmi.core.score.raw']).toBe('80');
        // The page is told this one was the package's own commit, not the autocommit.
        expect(tracks[0].flush).toBe(true);
    });

    it('posts scores immediately once ready', () => {
        const win = makeFakeWin();
        activateAnswered(win);
        deliver(win, { source: win.parent, data: { type: 'scorm', action: 'config', nonce: 'N2' } });
        win.API.LMSSetValue('cmi.core.lesson_status', 'completed');
        win.API.LMSCommit();
        const tracks = win.postedToParent.filter((m) => m.action === 'track');
        expect(tracks).toHaveLength(1);
        expect(tracks[0].exelearningBridge).toBe('N2');
        expect(tracks[0].cmi['cmi.core.lesson_status']).toBe('completed');
    });

    // Left before the commit, the page has only what it was handed as the score was written.
    it('hands each score over as it is written, before any commit', () => {
        const win = makeFakeWin();
        activateAnswered(win);
        deliver(win, { source: win.parent, data: { type: 'scorm', action: 'config', nonce: 'N3' } });
        win.API.LMSSetValue('cmi.core.score.raw', '80');
        expect(win.postedToParent.filter((m) => m.action === 'track')).toHaveLength(0);
        const held = win.postedToParent.filter((m) => m.action === 'hold');
        expect(held).toHaveLength(1);
        expect(held[0]).toMatchObject({ type: 'scorm', exelearningBridge: 'N3', cmi: { 'cmi.core.score.raw': '80' } });
    });

    it('lets the package know what became of its commit', () => {
        const win = makeFakeWin();
        activateAnswered(win);
        deliver(win, { source: win.parent, data: { type: 'scorm', action: 'config', nonce: 'N4' } });
        win.API.LMSSetValue('cmi.core.score.raw', '80');
        win.API.LMSCommit();
        deliver(win, { source: win.parent, data: { type: 'scorm', action: 'saved', ok: false } });
        expect(win.API.LMSGetLastError()).toBe('101');
        // Only the Moodle page can say so.
        deliver(win, { source: { other: true }, data: { type: 'scorm', action: 'saved', ok: true } });
        expect(win.API.LMSGetLastError()).toBe('101');
        deliver(win, { source: win.parent, data: { type: 'scorm', action: 'saved', ok: true } });
        expect(win.API.LMSGetLastError()).toBe('0');
    });

    it('keeps the buffer after a failed handoff and reports an error to the SCO', () => {
        const win = makeFakeWin();
        activateAnswered(win);
        deliver(win, { source: win.parent, data: { type: 'scorm', action: 'config', nonce: 'N' } });
        const post = win.parent.postMessage;
        win.parent.postMessage = () => { throw new Error('Frame unavailable'); };
        win.API.LMSSetValue('cmi.core.score.raw', '58');
        expect(win.API.LMSCommit()).toBe('false');
        expect(win.API.LMSGetLastError()).toBe('101');
        win.parent.postMessage = post;
        expect(win.API.LMSCommit()).toBe('true');
        expect(win.postedToParent.at(-1).cmi['cmi.core.score.raw']).toBe('58');
    });

    it('ignores messages whose source is not the parent window', () => {
        const win = makeFakeWin();
        shim.activate(win);
        win.API.LMSSetValue('cmi.core.score.raw', '50');
        win.API.LMSCommit();
        // A config from a foreign window must not unblock the queue.
        deliver(win, { source: { other: true }, data: { type: 'scorm', action: 'config', nonce: 'EVIL' } });
        expect(win.postedToParent.filter((m) => m.action === 'track')).toHaveLength(0);
    });
});

// In secure mode the tracker lives in the package document, so each page of a package
// starts a new one. The server grades what the last commit carries: without the
// results of the pages before, a package of several pages is graded on its last page.
describe('shim keeps the attempt across the pages of a package', () => {
    const CONFIG = { type: 'scorm', action: 'config', nonce: 'N' };
    const tracks = (win) => win.postedToParent.filter((m) => m.action === 'track');

    /** Opens a package page with one iDevice in the frame, answers it and reports its score. */
    function visit(frame, idevice, suspend) {
        document.body.innerHTML = `<div class="idevice_node" id="${idevice}"><button>Check</button></div>`;
        const win = makeFakeWin({ name: frame.name });
        activateAnswered(win);
        deliver(win, { source: win.parent, data: CONFIG });
        const before = win.API.LMSGetValue('cmi.suspend_data');
        win.API.LMSSetValue('cmi.suspend_data', suspend);
        win.API.LMSCommit();
        frame.name = win.name;       // The frame keeps its name when it moves to another page.
        return { win, before };
    }

    it('grades the iDevices of every page visited, not only those of the last one', () => {
        const frame = { name: '' };
        visit(frame, 'ide-a', '1. "A"; Score: 100%; Weight: 50%');
        // Page 2 reuses slot 1 of the package's own list, as eXeLearning does.
        const second = visit(frame, 'ide-b', '1. "B"; Score: 0%; Weight: 50%');

        // The package gets back what it saved on the page before...
        expect(second.before).toBe('1. "A"; Score: 100%; Weight: 50%');
        // ...and the commit carries both pages: 50 % overall, not 0 %.
        const last = tracks(second.win).pop();
        expect(last.itemscores).toEqual({
            'ide-a': { scorepct: 100, weighted: 50, title: 'A' },
            'ide-b': { scorepct: 0, weighted: 50, title: 'B' },
        });
        expect(last.answered.sort()).toEqual(['ide-a', 'ide-b']);
    });

    it('keeps the time of the answers given on the pages before', () => {
        const frame = { name: '' };
        const first = visit(frame, 'ide-a', '1. "A"; Score: 100%; Weight: 50%');
        const given = tracks(first.win).pop().answeredat['ide-a'];
        const second = visit(frame, 'ide-b', '1. "B"; Score: 0%; Weight: 50%');

        const last = tracks(second.win).pop();
        expect(given).toBeGreaterThan(0);
        expect(last.answeredat['ide-a']).toBe(given);
        expect(last.answeredat['ide-b']).toBeGreaterThanOrEqual(given);
    });

    it('sends on the next page what was written just before leaving the last one', () => {
        vi.useFakeTimers();
        try {
            document.body.innerHTML = '<div class="idevice_node" id="ide-a"><button>Check</button></div>';
            const first = makeFakeWin({ name: '' });
            activateAnswered(first);
            deliver(first, { source: first.parent, data: CONFIG });
            first.API.LMSSetValue('cmi.suspend_data', '1. "A"; Score: 100%; Weight: 50%');
            // The learner moves on before the 500 ms of the autocommit. Nothing runs
            // here on the way out: a browser drops a name written while the page is
            // going away (Chromium 158 does, at pagehide), so it has to be there already.
            expect(tracks(first)).toHaveLength(0);

            const second = makeFakeWin({ name: first.name });
            shim.activate(second);
            deliver(second, { source: second.parent, data: CONFIG });
            vi.advanceTimersByTime(500);
            expect(tracks(second)).toHaveLength(1);
            expect(tracks(second)[0].itemscores['ide-a'].scorepct).toBe(100);
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not send again on the next page what the last one already sent', () => {
        vi.useFakeTimers();
        try {
            const frame = { name: '' };
            const first = visit(frame, 'ide-a', '1. "A"; Score: 100%; Weight: 50%');
            expect(tracks(first.win)).toHaveLength(1);

            const second = makeFakeWin({ name: frame.name });
            shim.activate(second);
            deliver(second, { source: second.parent, data: CONFIG });
            vi.advanceTimersByTime(5000);
            expect(tracks(second)).toHaveLength(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it('shares the name with the storage the external-media child keeps on the next line', () => {
        const storage = '\nexe-storage:[{"a":"1"},{}]';
        const frame = { name: storage };
        visit(frame, 'ide-a', '1. "A"; Score: 100%; Weight: 50%');
        expect(frame.name.endsWith(storage)).toBe(true);
        const second = visit(frame, 'ide-b', '1. "B"; Score: 0%; Weight: 50%');
        expect(second.before).toBe('1. "A"; Score: 100%; Weight: 50%');
        expect(frame.name.split('\n')).toHaveLength(2);
    });

    it('keeps a state that holds a line separator of Unicode', () => {
        const frame = { name: '' };
        const data = '1. "A\u2028\u2029"; Score: 100%; Weight: 50%';
        visit(frame, 'ide-a', '1. "A\u2028"; Score: 0%; Weight: 50%');
        visit(frame, 'ide-a', data);
        expect(visit(frame, 'ide-b', data).before).toBe(data);
    });

    it('starts afresh when the frame carries a name that is not its own', () => {
        document.body.innerHTML = '<div class="idevice_node" id="ide-a"><button>Check</button></div>';
        for (const name of ['exelearningobject', 'exelearning-scorm:{not json', 'exelearning-scorm:"text"', 'exelearning-scorm:null']) {
            const win = makeFakeWin({ name });
            activateAnswered(win);
            expect(win.API.LMSGetValue('cmi.suspend_data')).toBe('');
        }
    });
});

describe('shim continues an unfinished attempt (DEC-193-01)', () => {
    const CONFIG = { type: 'scorm', action: 'config', nonce: 'N' };
    const tracks = (win) => win.postedToParent.filter((m) => m.action === 'track');
    // What view.php puts in the name of the frame when the visit continues an attempt.
    const RESUMED = 'exelearning-scorm:' + JSON.stringify({
        resume: {
            cmi: { 'cmi.suspend_data': '1. "A"; Score: 100%; Weight: 50%', 'cmi.core.lesson_status': 'incomplete' },
            itemscores: { 'ide-a': { scorepct: 100, weighted: 50, title: 'A' } },
        },
    });

    /** Opens a package page with one iDevice in the frame and lets the learner touch it. */
    function open(name, idevice) {
        document.body.innerHTML = `<div class="idevice_node" id="${idevice}"><button>Check</button></div>`;
        const win = makeFakeWin({ name });
        activateAnswered(win);
        deliver(win, { source: win.parent, data: CONFIG });
        return win;
    }

    it('gives the package back what the attempt left behind, and sends nothing for it', () => {
        const win = open(RESUMED, 'ide-b');

        expect(win.API.LMSGetValue('cmi.suspend_data')).toBe('1. "A"; Score: 100%; Weight: 50%');
        expect(win.API.LMSGetValue('cmi.core.lesson_status')).toBe('incomplete');
        win.API.LMSCommit();
        expect(tracks(win)).toHaveLength(0);
    });

    it('sends the results the server holds with the next answer, and says when that answer was given', () => {
        const win = open(RESUMED, 'ide-b');
        const before = Date.now();
        win.API.LMSSetValue('cmi.suspend_data', '1. "B"; Score: 50%; Weight: 50%');
        win.API.LMSCommit();

        const sent = tracks(win).pop();
        expect(sent.itemscores).toEqual({
            'ide-a': { scorepct: 100, weighted: 50, title: 'A' },
            'ide-b': { scorepct: 50, weighted: 50, title: 'B' },
        });
        // Only what was answered in this visit is named as answered, with its time.
        expect(sent.answered).toEqual(['ide-b']);
        expect(Object.keys(sent.answeredat)).toEqual(['ide-b']);
        expect(sent.answeredat['ide-b']).toBeGreaterThanOrEqual(before);
    });

    it('still knows on the next page which results came from the server', () => {
        const first = open(RESUMED, 'ide-b');
        first.API.LMSSetValue('cmi.suspend_data', '1. "B"; Score: 50%; Weight: 50%');
        first.API.LMSCommit();

        // The next page of the package: the same frame, another document and tracker.
        document.body.innerHTML = '<div class="idevice_node" id="ide-a"><button>Check</button></div>';
        const second = makeFakeWin({ name: first.name });
        shim.activate(second);
        deliver(second, { source: second.parent, data: CONFIG });
        second.API.LMSInitialize('');
        // The package writes back what it restores, before the learner touches anything:
        // that is not an answer, and the result the server holds stands.
        second.API.LMSSetValue('cmi.suspend_data', '1. "A"; Score: 0%; Weight: 50%');
        second.API.LMSCommit();

        const sent = tracks(second).pop();
        expect(sent.itemscores['ide-a'].scorepct).toBe(100);
        expect(sent.answered).toEqual(['ide-b']);
    });

    it('tells the page which package page the learner is on, once it has the nonce', () => {
        const href = 'https://moodle.test/mod/exelearning/content.php/5xk/42/7/html/page-2.html';
        const win = makeFakeWin({ location: { href } });
        shim.activate(win);
        const located = () => win.postedToParent.filter((m) => m.action === 'location');
        expect(located()).toHaveLength(0);

        deliver(win, { source: win.parent, data: CONFIG });
        expect(located()).toEqual([{ exelearningBridge: 'N', type: 'scorm', action: 'location', href }]);
    });
});

describe('shim boot', () => {
    it('activates in an opaque sandbox', () => {
        const win = makeFakeWin({ origin: 'null' });
        const handles = shim.boot(win);
        expect(handles).not.toBeNull();
        expect(win.API).toBeDefined();
    });

    it('stays dormant (no window.API) outside an opaque sandbox', () => {
        const win = makeFakeWin({ origin: 'https://moodle.test', localStorage: { setItem() {}, removeItem() {} }, API: undefined });
        const handles = shim.boot(win);
        expect(handles).toBeNull();
        expect(win.API).toBeUndefined();
    });
});

describe('relay pure validators', () => {
    it('isTrackMessage requires the scorm/track shape with a cmi object', () => {
        expect(relay.isTrackMessage({ type: 'scorm', action: 'track', cmi: {} })).toBe(true);
        expect(relay.isTrackMessage({ type: 'scorm', action: 'track' })).toBe(false);
        expect(relay.isTrackMessage({ type: 'scorm', action: 'track', cmi: [] })).toBe(false);
        expect(relay.isTrackMessage({ type: 'scorm', action: 'ready' })).toBe(false);
        expect(relay.isTrackMessage(null)).toBe(false);
    });

    // The external-media bundles talk over the same window pair, in a format of their own.
    it('isTrackMessage never takes a media message for a score', () => {
        expect(relay.isTrackMessage({ type: 'exe-media', v: 1, action: 'hello', helloId: 'h1' })).toBe(false);
    });

    it('isReadyMessage matches only the readiness announcement', () => {
        expect(relay.isReadyMessage({ type: 'scorm', action: 'ready' })).toBe(true);
        expect(relay.isReadyMessage({ type: 'scorm', action: 'track', cmi: {} })).toBe(false);
    });

    it('acceptTrack requires both a valid shape and the matching nonce', () => {
        const msg = { type: 'scorm', action: 'track', cmi: {}, exelearningBridge: 'N' };
        expect(relay.acceptTrack(msg, 'N')).toBe(true);
        expect(relay.acceptTrack(msg, 'OTHER')).toBe(false);
        expect(relay.acceptTrack({ type: 'scorm', action: 'track', cmi: {}, exelearningBridge: undefined }, 'N')).toBe(false);
    });

    it('acceptTrack never authenticates against a falsy expected nonce (no undefined===undefined)', () => {
        // A relay constructed without a nonce must reject even a perfectly-shaped message
        // that omits the field, rather than collapsing the nonce factor.
        expect(relay.acceptTrack({ type: 'scorm', action: 'track', cmi: {} }, undefined)).toBe(false);
        expect(relay.acceptTrack({ type: 'scorm', action: 'track', cmi: {}, exelearningBridge: undefined }, undefined)).toBe(false);
        expect(relay.acceptTrack({ type: 'scorm', action: 'track', cmi: {}, exelearningBridge: '' }, '')).toBe(false);
    });
});

describe('relay createRelay (message handling)', () => {
    // What track.php answers to a recorded commit, unless the test says otherwise.
    function setup(answer = { ok: true, body: '{"ok":true,"attempt":1}' }, extra = {}) {
        const cw = { postMessage: vi.fn() };
        const iframe = { contentWindow: cw };
        const elements = { exelearningobject: iframe, 'exelearning-unsaved': extra.notice || null };
        const doc = {
            getElementById: (id) => elements[id] || null,
            addEventListener: (type, fn) => { listeners[type] = fn; },
            visibilityState: 'visible',
        };
        const fetchCalls = [];
        const fetchImpl = (url, opts) => {
            fetchCalls.push({ url, opts });
            // A list answers the saves in order; its last entry answers the rest.
            const now = Array.isArray(answer) ? answer[Math.min(fetchCalls.length, answer.length) - 1] : answer;
            // A function answers when the test says so.
            if (typeof now === 'function') { return now(opts); }
            return now instanceof Error
                ? Promise.reject(now)
                : Promise.resolve({ ok: now.ok, text: () => Promise.resolve(now.body) });
        };
        const beaconCalls = [];
        const sendBeacon = (url, blob) => { beaconCalls.push({ url, blob }); return true; };
        const timers = [];
        const listeners = {};
        const win = {
            addEventListener: (type, fn) => { listeners[type] = fn; },
            setTimeout: (fn, ms) => {
                const timer = { fn, ms };
                timers.push(timer);
                return timer;
            },
            clearTimeout: timer => {
                const i = timers.indexOf(timer);
                if (i !== -1) timers.splice(i, 1);
            },
            ...extra.window,
        };
        const xhrCalls = [];
        const xhr = () => ({
            open: (method, url, async) => { xhrCalls.push({ method, url, async }); },
            setRequestHeader: () => {},
            send: (body) => { xhrCalls.at(-1).body = body; },
        });
        const r = relay.createRelay(
            {
                iframeid: 'exelearningobject', cmid: 42, trackurl: '/track.php?id=42',
                session: 'tok', sesskey: 'SK', nonce: 'N', ...extra.config,
            },
            { document: doc, window: win, fetch: fetchImpl, sendBeacon: extra.sendBeacon || sendBeacon, xhr }
        );
        const track = (raw = '90', more = {}) => r.onMessage({
            source: cw,
            data: { type: 'scorm', action: 'track', exelearningBridge: 'N', cmi: { 'cmi.core.score.raw': raw }, itemscores: {}, ...more },
        });
        // Lets the answer of a save be read.
        const settle = async () => { for (let i = 0; i < 5; i++) { await Promise.resolve(); } };
        return { r, cw, iframe, doc, fetchCalls, beaconCalls, xhrCalls, timers, listeners, track, settle };
    }

    it('replies to ready (from the iframe) with the config + nonce', () => {
        const { r, cw } = setup();
        r.onMessage({ source: cw, data: { type: 'scorm', action: 'ready' } });
        expect(cw.postMessage).toHaveBeenCalledTimes(1);
        expect(cw.postMessage.mock.calls[0][0]).toMatchObject({ type: 'scorm', action: 'config', nonce: 'N' });
    });

    it('forwards a valid track message to track.php with the trusted identity', () => {
        const { r, cw, fetchCalls } = setup();
        r.onMessage({
            source: cw,
            data: { type: 'scorm', action: 'track', exelearningBridge: 'N', cmi: { 'cmi.core.score.raw': '80' }, itemscores: { 'ide-a': { scorepct: 80 } } },
        });
        expect(fetchCalls).toHaveLength(1);
        expect(fetchCalls[0].url).toBe('/track.php?id=42');
        const body = JSON.parse(fetchCalls[0].opts.body);
        expect(body).toEqual({ id: 42, session: 'tok', sesskey: 'SK', view: 'N', sequence: 1, cmi: { 'cmi.core.score.raw': '80' }, itemscores: { 'ide-a': { scorepct: 80 } } });
    });

    it('carries the sesskey in the POST body, never in the endpoint URL (SEC-04)', () => {
        // track.php authenticates with require_body_sesskey(), so a relay that leaves
        // the key out of the body is rejected on every write. The identity fields come
        // from this trusted parent; only cmi/itemscores cross the bridge.
        const { r, cw, fetchCalls } = setup();
        r.onMessage({
            source: cw,
            data: { type: 'scorm', action: 'track', exelearningBridge: 'N', cmi: {} },
        });
        expect(JSON.parse(fetchCalls[0].opts.body).sesskey).toBe('SK');
        expect(fetchCalls[0].url).not.toContain('sesskey');
    });

    it('ignores a track message from a window other than the iframe', () => {
        const { r, fetchCalls } = setup();
        r.onMessage({ source: { foreign: true }, data: { type: 'scorm', action: 'track', exelearningBridge: 'N', cmi: {} } });
        expect(fetchCalls).toHaveLength(0);
    });

    it('ignores a message when the iframe has no contentWindow (no null===null match)', () => {
        const fetchCalls = [];
        const iframe = { contentWindow: null };   // present element, not navigable.
        const doc = { getElementById: (id) => (id === 'exelearningobject' ? iframe : null) };
        const r = relay.createRelay(
            { iframeid: 'exelearningobject', cmid: 42, trackurl: '/track.php?id=42', session: 'tok', nonce: 'N' },
            { document: doc, window: { addEventListener: () => {} }, fetch: (url, opts) => { fetchCalls.push({ url, opts }); return { catch: () => {} }; } }
        );
        // event.source === null would equal a null contentWindow without the guard.
        r.onMessage({ source: null, data: { type: 'scorm', action: 'track', exelearningBridge: 'N', cmi: {} } });
        expect(fetchCalls).toHaveLength(0);
    });

    it('ignores a track message with the wrong nonce or a bad shape', () => {
        const { r, cw, fetchCalls } = setup();
        r.onMessage({ source: cw, data: { type: 'scorm', action: 'track', exelearningBridge: 'WRONG', cmi: {} } });
        r.onMessage({ source: cw, data: { type: 'scorm', action: 'track', exelearningBridge: 'N' } }); // no cmi
        r.onMessage({ source: cw, data: { type: 'scorm', action: 'evil', exelearningBridge: 'N', cmi: {} } });
        expect(fetchCalls).toHaveLength(0);
    });

    it('ignores malformed score messages without discarding a pending result', async () => {
        const { r, track, beaconCalls, fetchCalls } = setup();
        const cmi = {};
        cmi.self = cmi;
        track('80', { action: 'hold' });
        track('90', { cmi });
        track('93', { action: 'hold', cmi: [] });
        track('94', { action: 'hold', cmi });
        r.flushBeacon();
        expect(fetchCalls).toHaveLength(0);
        expect(JSON.parse(await beaconCalls[0].blob.text()).cmi['cmi.core.score.raw']).toBe('80');
    });

    it('flushBeacon sends a payload that is still on its way when the page is left', () => {
        const { r, track, beaconCalls } = setup();
        track();
        r.flushBeacon();
        expect(beaconCalls).toHaveLength(1);
        expect(beaconCalls[0].url).toBe('/track.php?id=42');
    });

    it('sends nothing on leaving the page once track.php has recorded the result', async () => {
        const { r, track, settle, beaconCalls } = setup();
        track();
        await settle();
        r.flushBeacon();
        expect(beaconCalls).toHaveLength(0);
    });

    // track.php is a Moodle AJAX script: an expired session or a rejected session key
    // is answered with HTTP 200 and the error in the body.
    it.each([
        ['a bare success flag without an attempt', { ok: true, body: '{"ok":true}' }],
        ['a failure flag without an attempt', { ok: true, body: '{"ok":false}' }],
        ['an invalid attempt id', { ok: true, body: '{"ok":true,"attempt":0}' }],
        ['a rejected HTTP request', { ok: false, body: '{"ok":true,"attempt":1}' }],
        ['a Moodle error and status 200', { ok: true, body: '{"error":"Invalid sesskey","errorcode":"invalidsesskey"}' }],
        ['an answer that asks to send it again', { ok: false, body: '{"ok":false,"error":"locktimeout"}' }],
        ['a page that is not the endpoint answer', { ok: true, body: '<!DOCTYPE html><html><body>Log in</body></html>' }],
        ['no answer at all', new Error('offline')],
    ])('keeps a result that got %s, tries again and sends it when the page is left', async (label, answer) => {
        const { r, track, settle, fetchCalls, beaconCalls, timers } = setup(answer);
        track('70');
        await settle();
        expect(fetchCalls).toHaveLength(1);
        // Tried again a little later, three times at most.
        for (let attempt = 2; attempt <= 4; attempt++) {
            expect(timers).toHaveLength(attempt - 1);
            expect(timers[attempt - 2].ms).toBe(5000);
            timers[attempt - 2].fn();
            await settle();
            expect(fetchCalls).toHaveLength(attempt);
            expect(JSON.parse(fetchCalls[attempt - 1].opts.body).cmi['cmi.core.score.raw']).toBe('70');
        }
        expect(timers).toHaveLength(3);
        r.flushBeacon();
        expect(beaconCalls).toHaveLength(1);
    });

    // The retries cover a hiccup. A connection that was gone for longer leaves the result
    // waiting for the page to be left, and a learner who just sits there would lose it.
    it('sends a result it had stopped retrying as soon as the connection returns', async () => {
        const offline = new Error('offline');
        const { r, track, settle, fetchCalls, beaconCalls, timers, listeners } = setup(
            [offline, offline, offline, offline, { ok: true, body: '{"ok":true,"attempt":1}' }]
        );
        r.init();
        track('70');
        await settle();
        for (let attempt = 0; attempt < 3; attempt++) {
            timers.at(-1).fn();
            await settle();
        }
        expect(fetchCalls).toHaveLength(4);

        listeners.online();
        await settle();

        expect(fetchCalls).toHaveLength(5);
        expect(JSON.parse(fetchCalls[4].opts.body).cmi['cmi.core.score.raw']).toBe('70');
        r.flushBeacon();
        expect(beaconCalls).toHaveLength(0);
    });

    // The beacon a browser took as the page went into the back-forward cache proves
    // nothing about the server: back from it, what was still pending goes again.
    it('sends what was still waiting again when the page comes back from the back-forward cache', async () => {
        const offline = new Error('offline');
        const { r, track, settle, fetchCalls, listeners } = setup(
            [offline, { ok: true, body: '{"ok":true,"attempt":1}' }]
        );
        r.init();
        track('70');
        await settle();
        listeners.pagehide();

        // An ordinary page show (not out of the cache) sends nothing.
        listeners.pageshow({ persisted: false });
        await settle();
        expect(fetchCalls).toHaveLength(1);

        listeners.pageshow({ persisted: true });
        await settle();
        expect(fetchCalls).toHaveLength(2);
        expect(JSON.parse(fetchCalls[1].opts.body).cmi['cmi.core.score.raw']).toBe('70');
    });

    it('sends nothing when the connection returns and nothing was waiting', async () => {
        const { r, track, settle, fetchCalls, listeners } = setup();
        r.init();
        track();
        await settle();

        listeners.online();

        expect(fetchCalls).toHaveLength(1);
    });

    it('takes a result as saved when the endpoint recorded it without publishing a grade', async () => {
        const { r, track, settle, beaconCalls, timers } = setup({ ok: true, body: '{"ok":false,"attempt":1,"rawscore":80}' });
        track();
        await settle();
        r.flushBeacon();
        expect(beaconCalls).toHaveLength(0);
        expect(timers).toHaveLength(0);
    });

    it.each([{ ok: true, noop: true }, { ok: true, mode: 'preview' }])(
        'accepts %j without retrying or claiming a saved grade', async answer => {
            const { r, cw, track, settle, fetchCalls, beaconCalls, listeners } = setup({ ok: true, body: JSON.stringify(answer) });
            r.init();
            track();
            await settle();
            listeners.online();
            listeners.pagehide();
            expect(fetchCalls).toHaveLength(1);
            expect(beaconCalls).toHaveLength(0);
            expect(cw.postMessage).not.toHaveBeenCalled();
        }
    );

    it('does not take the answer to an older result as confirming a newer one', async () => {
        const { r, track, settle, beaconCalls } = setup([
            { ok: true, body: '{"ok":true,"attempt":1}' },
            new Error('offline'),
        ]);
        track('50');
        track('90');     // Written while the first save is on its way; its own save fails.
        await settle();
        r.flushBeacon();
        expect(beaconCalls).toHaveLength(1);
        expect(JSON.parse(await beaconCalls[0].blob.text()).cmi['cmi.core.score.raw']).toBe('90');
    });

    it('does not keep an ordinary save alive: browsers refuse a kept-alive body over 64 KiB', () => {
        const { track, fetchCalls } = setup();
        track();
        expect(fetchCalls[0].opts.keepalive).toBeUndefined();
    });

    // Answered after a newer one, an older save would put its scores back.
    it('numbers full buffers in the relay and reuses the same number on beacon and retry', async () => {
        const { r, track, listeners, fetchCalls, beaconCalls, settle } = setup(new Error('offline'));
        r.init();
        track('50', { sequence: 77, view: 'forged' });
        await settle();
        track('90', { action: 'hold' });
        listeners.pagehide();
        listeners.pageshow({ persisted: true });
        await settle();
        const bodies = fetchCalls.map(call => JSON.parse(call.opts.body));
        expect(bodies[0]).toMatchObject({ view: 'N', sequence: 1 });
        expect(bodies[1]).toMatchObject({ view: 'N', sequence: 2 });
        expect(await beaconCalls[0].blob.text()).toBe(fetchCalls[1].opts.body);
        listeners.online();
        expect(fetchCalls[2].opts.body).toBe(fetchCalls[1].opts.body);
    });

    it('sends one save at a time, and the newest one once the save on its way is answered', async () => {
        let answerFirst;
        const first = new Promise((resolve) => { answerFirst = resolve; });
        const { track, settle, fetchCalls } = setup([() => first, { ok: true, body: '{"ok":true,"attempt":1}' }]);
        track('50');
        track('70');
        track('90');
        await settle();
        expect(fetchCalls).toHaveLength(1);

        answerFirst({ ok: true, text: () => Promise.resolve('{"ok":true,"attempt":1}') });
        await settle();

        expect(fetchCalls).toHaveLength(2);
        expect(JSON.parse(fetchCalls[1].opts.body).cmi['cmi.core.score.raw']).toBe('90');
    });

    it('does not send again what is already waiting to go or already recorded', async () => {
        const { track, settle, fetchCalls } = setup();
        track('90');
        track('90');
        await settle();
        track('90');
        await settle();
        expect(fetchCalls).toHaveLength(1);
    });

    it('gives a new result its own tries, whatever an earlier one used up', async () => {
        const { track, settle, fetchCalls, timers } = setup(new Error('offline'));
        track('70');
        await settle();
        for (let attempt = 0; attempt < 3; attempt++) {
            timers.at(-1).fn();
            await settle();
        }
        expect(fetchCalls).toHaveLength(4);
        expect(timers).toHaveLength(3);

        track('80');
        await settle();

        expect(fetchCalls).toHaveLength(5);
        expect(timers).toHaveLength(4);
        timers.at(-1).fn();
        await settle();
        expect(JSON.parse(fetchCalls[5].opts.body).cmi['cmi.core.score.raw']).toBe('80');
    });

    // LMSCommit, or a save button: the learner asked for it, so it goes once more.
    it('sends what is still waiting again when the package commits it, also after the tries ran out', async () => {
        const never = () => new Promise(() => {});
        const { r, cw, settle, fetchCalls, timers } = setup([new Error('offline'), new Error('offline'), new Error('offline'), new Error('offline'), never]);
        const commit = (flush) => r.onMessage({
            source: cw,
            data: { type: 'scorm', action: 'track', exelearningBridge: 'N', cmi: { 'cmi.core.score.raw': '70' }, itemscores: {}, flush },
        });
        commit(false);
        await settle();
        for (let attempt = 0; attempt < 3; attempt++) {
            timers.at(-1).fn();
            await settle();
        }
        expect(fetchCalls).toHaveLength(4);

        // The same data written again by the autocommit is nothing new.
        commit(false);
        await settle();
        expect(fetchCalls).toHaveLength(4);

        commit(true);
        await settle();
        expect(fetchCalls).toHaveLength(5);

        // One request for it at most: not again while that one is on its way.
        commit(true);
        await settle();
        expect(fetchCalls).toHaveLength(5);
    });

    // With one save at a time, a save that never answers would hold back every later one.
    it('gives up on a save that does not answer in time, and tries again', async () => {
        const aborted = [];
        class AbortController {
            constructor() { this.signal = { onabort: null }; }
            abort() { aborted.push(this); this.signal.onabort(); }
        }
        const never = (opts) => new Promise((resolve, reject) => { opts.signal.onabort = () => reject(new Error('aborted')); });
        const { track, settle, fetchCalls, timers } = setup(never, { window: { AbortController } });
        track('70');
        await settle();
        expect(timers).toHaveLength(1);
        expect(timers[0].ms).toBe(30000);

        timers[0].fn();
        await settle();

        expect(aborted).toHaveLength(1);
        // Tried again as any save that failed.
        expect(timers.at(-1).ms).toBe(5000);
        timers.at(-1).fn();
        await settle();
        expect(fetchCalls).toHaveLength(2);
    });

    // Browsers can refuse a beacon. Synchronous XHR is a last, best-effort attempt.
    it.each([
        ['is too large for a beacon', 'x'.repeat(70 * 1024), undefined],
        ['exceeds the UTF-8 byte limit', 'é'.repeat(40 * 1024), undefined],
        ['the browser refuses as a beacon', '90', () => false],
    ])('sends a result that %s synchronously when the page is left', (label, raw, sendBeacon) => {
        const { r, track, xhrCalls } = setup(new Error('offline'), { sendBeacon });
        track(raw);
        r.flushBeacon();
        expect(xhrCalls).toHaveLength(1);
        expect(xhrCalls[0]).toMatchObject({ method: 'POST', url: '/track.php?id=42', async: false });
        expect(JSON.parse(xhrCalls[0].body).cmi['cmi.core.score.raw']).toBe(raw);
    });

    // The package writes a score and commits it up to half a second later, or not at all.
    // Left before that, this page has only what the package handed over as it wrote it.
    describe('what the package has written but not committed', () => {
        it('is not sent until it is committed', async () => {
            const { track, settle, fetchCalls } = setup();
            track('70', { action: 'hold' });
            await settle();
            expect(fetchCalls).toHaveLength(0);
            track('70');
            expect(fetchCalls).toHaveLength(1);
        });

        it.each([0, 1])('counts the sequence in a held request at 60 KiB plus %i byte', async extra => {
            const cmi = { 'cmi.core.score.raw': '90', 'cmi.suspend_data': '' };
            const probe = setup();
            probe.track('90', { cmi });
            const overhead = new Blob([probe.fetchCalls[0].opts.body]).size;
            const size = 60 * 1024 + extra;
            cmi['cmi.suspend_data'] = 'x'.repeat(size - overhead);

            const { track, timers, fetchCalls, r, beaconCalls, settle } = setup();
            track('90', { action: 'hold', cmi });
            expect(timers).toHaveLength(extra);
            if (extra) {
                timers[0].fn();
                expect(new Blob([fetchCalls[0].opts.body]).size).toBe(size);
                await settle();
            }
            r.flushBeacon();
            expect(beaconCalls.map(call => call.blob.size)).toEqual(extra ? [] : [size]);
        });

        it('sends the latest oversized answer promptly, coalescing a burst and a subsequent commit', async () => {
            const { track, timers, fetchCalls, settle } = setup();
            const cmi = { 'cmi.suspend_data': 'á'.repeat(35 * 1024) };
            track('', { action: 'hold', cmi });
            track('70', { action: 'hold' });
            expect(timers).toHaveLength(0);
            const first = { ...cmi, 'cmi.core.score.raw': '0' };
            const last = { ...cmi, 'cmi.core.score.raw': '95' };
            track('0', { action: 'hold', cmi: first });
            track('95', { action: 'hold', cmi: last });
            expect(timers).toHaveLength(1);
            expect(timers[0].ms).toBe(0);
            timers[0].fn();
            expect(fetchCalls).toHaveLength(1);
            expect(JSON.parse(fetchCalls[0].opts.body).cmi).toEqual(last);
            track('95', { cmi: last, flush: true });
            await settle();
            track('95', { cmi: last, flush: true });
            expect(fetchCalls).toHaveLength(1);
        });

        it('uses the ordinary commit if it arrives before the oversized buffer timer', async () => {
            const { track, timers, fetchCalls, settle } = setup();
            const cmi = { 'cmi.suspend_data': 'x'.repeat(75 * 1024), 'cmi.score.raw': '70' };
            track('70', { action: 'hold', cmi });
            const timer = timers[0];
            track('70', { cmi, flush: true });
            await settle();
            timer.fn();
            expect(fetchCalls).toHaveLength(1);
        });

        it('starts a large save when hidden before autocommit, and waits for confirmation', async () => {
            const { r, cw, doc, track, listeners, settle, fetchCalls, beaconCalls, xhrCalls } = setup();
            const raw = 'á'.repeat(35 * 1024);
            r.init();
            track(raw, { action: 'hold' });
            listeners.visibilitychange();
            expect(fetchCalls).toHaveLength(0);
            doc.visibilityState = 'hidden';
            listeners.visibilitychange();
            listeners.visibilitychange();
            track(raw);
            expect(fetchCalls).toHaveLength(1);
            expect(JSON.parse(fetchCalls[0].opts.body).cmi['cmi.core.score.raw']).toBe(raw);
            expect(fetchCalls[0].opts.keepalive).toBeUndefined();
            expect(cw.postMessage).not.toHaveBeenCalled();
            await settle();
            expect(cw.postMessage).toHaveBeenCalledWith({ type: 'scorm', action: 'saved', ok: true }, '*');
            listeners.pagehide();
            expect(beaconCalls).toHaveLength(0);
            expect(xhrCalls).toHaveLength(0);
        });

        it('retries a held-only beacon after a BFCache restoration, even if the beacon was queued', async () => {
            const { r, cw, track, listeners, settle, fetchCalls, beaconCalls } = setup();
            r.init();
            track('70', { action: 'hold' });
            listeners.pagehide();
            expect(beaconCalls).toHaveLength(1);
            expect(cw.postMessage).not.toHaveBeenCalled();
            listeners.pageshow({ persisted: true });
            expect(fetchCalls).toHaveLength(1);
            expect(fetchCalls[0].opts.body).toBe(await beaconCalls[0].blob.text());
            await settle();
            expect(cw.postMessage).toHaveBeenCalledOnce();
            listeners.pageshow({ persisted: true });
            expect(fetchCalls).toHaveLength(1);
        });

        it('queues the latest write even if it restores the previous confirmed score', async () => {
            const { r, track, settle, beaconCalls } = setup();
            track('70');
            await settle();
            track('90');
            track('70', { action: 'hold' });
            r.flushBeacon();
            expect(JSON.parse(await beaconCalls[0].blob.text()).cmi['cmi.core.score.raw']).toBe('70');
        });

        it('is sent when the page is left before the commit', async () => {
            const { r, track, beaconCalls } = setup();
            track('70', { action: 'hold' });
            r.flushBeacon();
            expect(beaconCalls).toHaveLength(1);
            expect(JSON.parse(await beaconCalls[0].blob.text()).cmi['cmi.core.score.raw']).toBe('70');
        });

        it('goes instead of an older result still waiting, which it contains', async () => {
            const { r, track, settle, beaconCalls } = setup(new Error('offline'));
            track('50');
            await settle();
            track('70', { action: 'hold' });
            r.flushBeacon();
            expect(beaconCalls).toHaveLength(1);
            expect(JSON.parse(await beaconCalls[0].blob.text()).cmi['cmi.core.score.raw']).toBe('70');
        });

        it('sends nothing on leaving when the server has it, or a commit has replaced it', async () => {
            const { r, track, settle, beaconCalls } = setup();
            track('50', { action: 'hold' });
            track('70');
            await settle();
            r.flushBeacon();
            track('70', { action: 'hold' });
            r.flushBeacon();
            expect(beaconCalls).toHaveLength(0);
        });
    });

    // Posting a message saves nothing: the package hears what became of its commit.
    it.each(['hold', 'track'])('never acknowledges an older score after another %s', async action => {
        let resolve;
        const second = new Promise(done => { resolve = done; });
        const { track, cw, settle, fetchCalls } = setup([{ ok: true, body: '{"ok":true,"attempt":1}' }, () => second]);
        track('55');
        track('92', { action });
        await settle();
        expect(cw.postMessage).not.toHaveBeenCalled();
        track('92');
        expect(fetchCalls).toHaveLength(2);
        resolve({ ok: true, text: () => Promise.resolve('{"ok":true,"attempt":1}') });
        await settle();
        expect(cw.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'scorm', action: 'saved', ok: true }, '*');
    });

    it('does not settle a later equal score with an earlier acknowledgement', async () => {
        const { track, cw, settle, fetchCalls } = setup({ ok: true, body: '{"ok":true,"attempt":1}' });
        track('70');
        track('90');
        track('70');
        await settle();
        await settle();
        expect(fetchCalls.map(call => JSON.parse(call.opts.body).sequence)).toEqual([1, 3]);
        expect(cw.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'scorm', action: 'saved', ok: true }, '*');
    });

    it('tells the package whether each commit was recorded', async () => {
        const { cw, track, settle } = setup([new Error('offline'), { ok: true, body: '{"ok":true,"attempt":1}' }]);
        track('70');
        expect(cw.postMessage).not.toHaveBeenCalled();
        await settle();
        expect(cw.postMessage.mock.calls.map(([message]) => message)).toEqual([{ type: 'scorm', action: 'saved', ok: false }]);
        track('80');
        await settle();
        expect(cw.postMessage.mock.calls.at(-1)[0]).toEqual({ type: 'scorm', action: 'saved', ok: true });
    });

    describe('telling the learner that a result could not be saved', () => {
        const unsaved = {
            id: 'exelearning-unsaved', failed: 'Not saved', saving: 'Saving', saved: 'Saved',
            maxattemptsreached: 'No attempts left', attemptdeleted: 'Attempt deleted',
        };
        const recorded = { ok: true, body: '{"ok":true,"attempt":1}' };
        function withNotice(answer) {
            const notice = document.createElement('div');
            notice.className = 'alert alert-warning';
            notice.style.display = 'none';
            notice.innerHTML = '<span></span> <button type="button">Retry</button>';
            const all = setup(answer, { notice, config: { unsaved } });
            const button = notice.querySelector('button');
            return {
                ...all, notice, button,
                shown: () => (notice.style.display === 'none' ? null : notice.querySelector('span').textContent),
                offers: () => button.style.display !== 'none',
                useUpTries: async () => {
                    await all.settle();
                    for (let i = 0; i < 3; i++) { all.timers.at(-1).fn(); await all.settle(); }
                },
            };
        }

        it('keeps the result available for manual retry after Moodle returns an expired session', async () => {
            const expired = { ok: true, body: '{"errorcode":"invalidsesskey"}' };
            const { track, settle, shown, offers, useUpTries, button, fetchCalls } = withNotice(
                [expired, expired, expired, expired, recorded]
            );
            track('70');
            await useUpTries();
            expect(shown()).toBe('Not saved');
            expect(offers()).toBe(true);
            button.click();
            await settle();
            expect(shown()).toBe('Saved');
            expect(fetchCalls).toHaveLength(5);
            expect(new Set(fetchCalls.map(call => call.opts.body)).size).toBe(1);
        });

        it('says nothing while it is still trying, then says so and offers to try again', async () => {
            const { track, settle, timers, shown, offers } = withNotice(new Error('offline'));
            track('70');
            await settle();
            for (let i = 0; i < 3; i++) {
                expect(shown()).toBeNull();
                timers.at(-1).fn();
                await settle();
            }
            expect(shown()).toBe('Not saved');
            expect(offers()).toBe(true);
        });

        it('sends it again from the button, and says what came of it', async () => {
            const offline = new Error('offline');
            const { track, settle, fetchCalls, beaconCalls, r, timers, notice, button, shown, offers, useUpTries } = withNotice(
                [offline, offline, offline, offline, offline, recorded]
            );
            track('70');
            await useUpTries();

            button.click();
            expect(shown()).toBe('Saving');
            await settle();
            expect(fetchCalls).toHaveLength(5);
            // Asked for by the learner: told at once, while it goes on trying.
            expect(shown()).toBe('Not saved');

            button.click();
            await settle();
            expect(fetchCalls).toHaveLength(6);
            expect(JSON.parse(fetchCalls[5].opts.body).cmi['cmi.core.score.raw']).toBe('70');
            expect(shown()).toBe('Saved');
            expect(offers()).toBe(false);
            expect(notice.classList.contains('alert-success')).toBe(true);
            r.flushBeacon();
            expect(beaconCalls).toHaveLength(0);

            timers.at(-1).fn();
            expect(shown()).toBeNull();
        });

        it('does not announce the same failure again at each automatic try', async () => {
            const { track, settle, timers, notice, button, shown, useUpTries } = withNotice(new Error('offline'));
            track('70');
            await useUpTries();
            button.click();
            await settle();
            expect(shown()).toBe('Not saved');
            const text = notice.querySelector('span').firstChild;
            timers.at(-1).fn();
            await settle();
            expect(notice.querySelector('span').firstChild).toBe(text);
        });

        it('gives the keyboard back to the package when the button it was on goes away', async () => {
            const offline = new Error('offline');
            const { track, settle, iframe, notice, button, useUpTries } = withNotice([offline, offline, offline, offline, recorded]);
            iframe.focus = vi.fn();
            document.body.append(notice);
            track('70');
            await useUpTries();
            button.focus();
            button.click();
            await settle();
            expect(iframe.focus).toHaveBeenCalledTimes(1);
            notice.remove();
        });

        it('is settled by a later answer, which carries the one that was not saved', async () => {
            const offline = new Error('offline');
            const { track, settle, shown, useUpTries } = withNotice([offline, offline, offline, offline, recorded]);
            track('70');
            await useUpTries();
            track('80');
            await settle();
            expect(shown()).toBe('Saved');
        });

        it('announces a slow save and waits for confirmation before announcing success', async () => {
            let resolve;
            const pending = new Promise(done => { resolve = done; });
            const { track, shown, settle, timers, offers } = withNotice(() => pending);
            track('70');
            expect(shown()).toBeNull();
            expect(timers[0].ms).toBe(3000);
            timers[0].fn();
            expect(shown()).toBe('Saving');
            expect(offers()).toBe(false);
            resolve({ ok: true, text: () => Promise.resolve(recorded.body) });
            await settle();
            expect(shown()).toBe('Saved');
        });

        it('keeps the notice pending when the retry succeeds but a newer result is still in flight', async () => {
            const offline = new Error('offline');
            let resolve;
            const latest = new Promise(done => { resolve = done; });
            const { track, settle, useUpTries, button, shown } = withNotice(
                [offline, offline, offline, offline, recorded, () => latest]
            );
            track('55');
            await useUpTries();
            button.click();
            track('90');
            await settle();
            expect(shown()).toBe('Saving');
            resolve({ ok: true, text: () => Promise.resolve(recorded.body) });
            await settle();
            expect(shown()).toBe('Saved');
            track('95', { action: 'hold' });
            expect(shown()).not.toBe('Saved');
        });

        it('says nothing about a save that went well', async () => {
            const { track, settle, shown } = withNotice(recorded);
            track('70');
            await settle();
            expect(shown()).toBeNull();
        });

        // No retry changes these answers, so the learner is told at once and why.
        it.each([
            ['maxattemptsreached', { ok: false, body: '{"ok":false,"error":"maxattemptsreached"}' }, 'No attempts left'],
            ['attemptdeleted', { ok: true, body: '{"ok":false,"error":"attemptdeleted"}' }, 'Attempt deleted'],
        ])('gives the reason of a refusal (%s) and does not try again', async (label, answer, text) => {
            const { r, track, settle, timers, fetchCalls, shown, offers, listeners, beaconCalls } = withNotice(answer);
            r.init();
            track('70');
            await settle();
            listeners.online();
            listeners.pagehide();
            listeners.pageshow({ persisted: true });
            expect(beaconCalls).toHaveLength(0);
            expect(shown()).toBe(text);
            expect(offers()).toBe(false);
            expect(timers).toHaveLength(0);
            expect(fetchCalls).toHaveLength(1);
        });
    });

    // The frame reads the package without the session cookie, so moving through its
    // pages does not keep the Moodle session alive, as it would same-origin.
    describe('keeping the Moodle session alive while the learner reads', () => {
        afterEach(() => { vi.restoreAllMocks(); });

        const ready = (r, cw) => r.onMessage({ source: cw, data: { type: 'scorm', action: 'ready' } });

        it('tells Moodle the learner is there when a package page loads, once a minute at most', async () => {
            const clock = vi.spyOn(Date, 'now').mockReturnValue(1000000);
            const { r, cw, fetchCalls, beaconCalls, settle } = setup();
            ready(r, cw);                       // The first page: the activity page has just been served.
            expect(fetchCalls).toHaveLength(0);

            clock.mockReturnValue(1000000 + 61000);
            ready(r, cw);
            ready(r, cw);
            await settle();

            expect(fetchCalls).toHaveLength(1);
            // Nothing to record: who is asking, and no data.
            expect(JSON.parse(fetchCalls[0].opts.body)).toEqual({ id: 42, session: 'tok', sesskey: 'SK', cmi: {} });
            // It is not a result: nothing waits to be sent again.
            r.flushBeacon();
            expect(beaconCalls).toHaveLength(0);

            clock.mockReturnValue(1000000 + 61000 + 30000);
            ready(r, cw);
            expect(fetchCalls).toHaveLength(1);
        });

        it('says nothing for a window that is not the package frame', () => {
            const clock = vi.spyOn(Date, 'now').mockReturnValue(1000000);
            const { r, fetchCalls } = setup();
            clock.mockReturnValue(1000000 + 61000);
            ready(r, { postMessage: vi.fn() });
            expect(fetchCalls).toHaveLength(0);
        });
    });

});

describe('relay reports the package page and names the package (DEC-193-01)', () => {
    const BASE = 'https://moodle.test/mod/exelearning/content.php/5xk/42/7/';
    const STORED = { ok: true, body: '{"ok":true,"noop":true,"location":"stored"}' };

    function setup(answer = STORED, config = {}) {
        const cw = { postMessage: vi.fn() };
        const doc = { getElementById: (id) => (id === 'exelearningobject' ? { contentWindow: cw } : null) };
        const bodies = [];
        const answers = [];
        const fetchImpl = (url, opts) => {
            bodies.push(JSON.parse(opts.body));
            const now = Array.isArray(answer) ? answer[Math.min(bodies.length, answer.length) - 1] : answer;
            if (now === 'later') { return new Promise((resolve) => { answers.push(resolve); }); }
            return Promise.resolve({ ok: now.ok, text: () => Promise.resolve(now.body) });
        };
        const timers = [];
        const win = {
            addEventListener: () => {},
            setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
            clearTimeout: () => {},
        };
        const r = relay.createRelay({
            iframeid: 'exelearningobject', cmid: 42, trackurl: '/track.php?id=42', session: 'tok', sesskey: 'SK',
            nonce: 'N', contentbase: BASE, location: 'index.html', package: 'HASH', ...config,
        }, { document: doc, window: win, fetch: fetchImpl, sendBeacon: () => true });
        const at = (page, nonce = 'N') => r.onMessage({
            source: cw,
            data: { type: 'scorm', action: 'location', exelearningBridge: nonce, href: BASE + page },
        });
        const settle = async () => { for (let i = 0; i < 6; i++) { await Promise.resolve(); } };
        const answerNext = (now = STORED) => answers.shift()({ ok: now.ok, text: () => Promise.resolve(now.body) });
        return { r, cw, bodies, timers, at, settle, answerNext };
    }

    it('names the package and when each answer was given in a save', () => {
        const { r, cw, bodies } = setup();
        r.onMessage({ source: cw, data: {
            type: 'scorm', action: 'track', exelearningBridge: 'N', cmi: { 'cmi.core.score.raw': '80' },
            itemscores: {}, answered: ['ide-a'], answeredat: { 'ide-a': 1765700000000 },
        } });
        expect(bodies[0]).toMatchObject({ package: 'HASH', answered: ['ide-a'], answeredat: { 'ide-a': 1765700000000 } });
    });

    it('reports the page the frame says it is on, in a request of its own and without the grant', () => {
        const { bodies, at } = setup();
        at('html/p%C3%A1gina%202.html?exe-teacher=1#ide-a');
        expect(bodies).toEqual([{ id: 42, sesskey: 'SK', cmi: {}, location: 'html/página 2.html' }]);
    });

    it('reports nothing for the page the server remembers, an address outside the package or a wrong nonce', () => {
        const { r, cw, bodies, at } = setup();
        at('index.html');
        at('');
        at('html/page-2.html', 'other');
        r.onMessage({ source: cw, data: { type: 'scorm', action: 'location', exelearningBridge: 'N', href: 'https://elsewhere.test/x.html' } });
        r.onMessage({ source: cw, data: { type: 'scorm', action: 'location', exelearningBridge: 'N', href: BASE + '%E0%A4%A' } });
        r.onMessage({ source: cw, data: { type: 'scorm', action: 'location', exelearningBridge: 'N', href: 42 } });
        expect(bodies).toEqual([]);
    });

    it('reports nothing when the visit resumes nothing', () => {
        const { bodies, at } = setup(STORED, { contentbase: undefined });
        at('html/page-2.html');
        expect(bodies).toEqual([]);
    });

    it('sends one position at a time, and the newest once the one on its way is answered', async () => {
        const { bodies, at, settle, answerNext } = setup('later');
        at('html/page-2.html');
        at('html/page-3.html');
        at('html/page-4.html');
        expect(bodies.map((b) => b.location)).toEqual(['html/page-2.html']);
        answerNext();
        await settle();
        expect(bodies.map((b) => b.location)).toEqual(['html/page-2.html', 'html/page-4.html']);
    });

    it('sends a position again while the server has not answered for it, three times at most', async () => {
        // A Moodle error comes with HTTP 200 and no word about the position.
        const { bodies, timers, at, settle } = setup({ ok: true, body: '{"error":"sessionexpired"}' });
        at('html/page-2.html');
        for (let i = 0; i < 5; i++) {
            await settle();
            if (timers.length) { timers.shift().fn(); }
        }
        expect(bodies).toHaveLength(4);
    });

    it('takes an answer that is not the endpoint\'s, or no answer at all, as not stored', async () => {
        // A login page served with HTTP 200, then a request the browser refuses to make.
        const { bodies, timers, at, settle } = setup([{ ok: true, body: '<html>Log in</html>' }, STORED]);
        at('html/page-2.html');
        await settle();
        expect(timers).toHaveLength(1);
        timers.shift().fn();
        await settle();
        expect(bodies.map((b) => b.location)).toEqual(['html/page-2.html', 'html/page-2.html']);
        expect(timers).toHaveLength(0);

        const refused = relay.createRelay(
            { iframeid: 'exelearningobject', cmid: 42, trackurl: '/t', sesskey: 'SK', nonce: 'N', contentbase: BASE },
            {
                document: { getElementById: () => ({ contentWindow: window }) },
                window: { addEventListener: () => {}, setTimeout: (fn, ms) => { timers.push({ fn, ms }); return 1; }, clearTimeout: () => {} },
                fetch: () => { throw new Error('refused'); },
            }
        );
        refused.onMessage({ source: window, data: { type: 'scorm', action: 'location', exelearningBridge: 'N', href: BASE + 'html/page-2.html' } });
        await settle();
        expect(timers).toHaveLength(1);
    });

    it('does not send again a position the server stored, refused as no page of the package, or ignores', async () => {
        for (const location of ['stored', 'invalid', 'ignored']) {
            const { bodies, timers, at, settle } = setup({ ok: true, body: JSON.stringify({ ok: true, location }) });
            at('html/page-2.html');
            await settle();
            expect(timers).toHaveLength(0);
            expect(bodies).toHaveLength(1);
        }
    });

    it('gives up on the old page when the learner moves on while it waits to be sent again', async () => {
        const { bodies, timers, at, settle } = setup([{ ok: false, body: '' }, STORED]);
        at('html/page-2.html');
        await settle();
        const again = timers.shift();
        at('html/page-3.html');
        await settle();
        again.fn();
        await settle();
        expect(bodies.map((b) => b.location)).toEqual(['html/page-2.html', 'html/page-3.html']);
    });
});

describe('relay watchdog (no silent legacy fallback)', () => {
    function setupWatchdog() {
        const cw = { postMessage: () => {} };
        const iframe = { contentWindow: cw, style: { display: '' } };
        const blocked = { style: { display: 'none' } };
        const doc = { getElementById: (id) => (id === 'exelearningobject' ? iframe : (id === 'blk' ? blocked : null)) };
        let timerFn = null;
        const win = {
            addEventListener: () => {},
            setTimeout: (fn) => { timerFn = fn; return 1; },
            clearTimeout: () => { timerFn = null; },
        };
        const r = relay.createRelay(
            { iframeid: 'exelearningobject', nonce: 'N', blockedid: 'blk', watchdogms: 5 },
            { document: doc, window: win, fetch: () => ({ catch: () => {} }) }
        );
        return { r, cw, iframe, blocked, fire: () => timerFn && timerFn() };
    }

    it('reveals the blocked notice and hides the iframe when ready never arrives', () => {
        const { r, iframe, blocked, fire } = setupWatchdog();
        r.startWatchdog();
        fire();
        expect(blocked.style.display).toBe('');
        expect(iframe.style.display).toBe('none');
    });

    it('is cleared when the iframe signals ready (secure mode rendered)', () => {
        const { r, cw, blocked, fire } = setupWatchdog();
        r.startWatchdog();
        r.onMessage({ source: cw, data: { type: 'scorm', action: 'ready' } });
        fire(); // no-op: watchdog was cleared.
        expect(blocked.style.display).toBe('none');
    });

    it('shows the package again when it reports after the notice was shown (a slow load)', () => {
        const { r, cw, iframe, blocked, fire } = setupWatchdog();
        r.startWatchdog();
        fire();
        expect(iframe.style.display).toBe('none');
        r.onMessage({ source: cw, data: { type: 'scorm', action: 'ready' } });
        expect(iframe.style.display).toBe('');
        expect(blocked.style.display).toBe('none');
    });

    // Fast path: an iframe element fires 'load' even when its navigation ended in an
    // error page (e.g. an opaque token URL that 404s on a service-worker host that does
    // not control opaque subframes). The relay then only grants a short grace before the
    // notice, so it never sits behind the long flat watchdog (the Moodle Playground is
    // such a host).
    function setupLoadWatchdog() {
        let loadHandler = null;
        const timers = [];
        const cw = { postMessage: () => {} };
        const iframe = {
            contentWindow: cw,
            style: { display: '' },
            addEventListener: (type, fn) => { if (type === 'load') { loadHandler = fn; } },
        };
        const blocked = { style: { display: 'none' } };
        const doc = { getElementById: (id) => (id === 'exelearningobject' ? iframe : (id === 'blk' ? blocked : null)) };
        const win = {
            addEventListener: () => {},
            setTimeout: (fn) => { timers.push(fn); return timers.length; },
            clearTimeout: () => {},
        };
        const r = relay.createRelay(
            { iframeid: 'exelearningobject', nonce: 'N', blockedid: 'blk', watchdogms: 100000, gracems: 5 },
            { document: doc, window: win, fetch: () => ({ catch: () => {} }) }
        );
        return { r, cw, iframe, blocked, timers, load: () => loadHandler && loadHandler() };
    }

    it('reveals the notice on the short grace timer after the iframe loads, not the long watchdog', () => {
        const { r, iframe, blocked, timers, load } = setupLoadWatchdog();
        r.startWatchdog();
        expect(timers).toHaveLength(1);   // only the flat watchdog so far.
        load();                            // iframe finished loading (e.g. the 404 page).
        expect(timers).toHaveLength(2);   // a short grace timer was armed.
        timers[1]();                       // fire ONLY the grace timer (not the long one).
        expect(blocked.style.display).toBe('');
        expect(iframe.style.display).toBe('none');
    });

    it('does not arm the grace timer when the iframe is already ready before it loads', () => {
        const { r, cw, blocked, timers, load } = setupLoadWatchdog();
        r.startWatchdog();
        r.onMessage({ source: cw, data: { type: 'scorm', action: 'ready' } });
        load();                            // ready already seen -> no grace timer.
        expect(timers).toHaveLength(1);
        timers.forEach((fn) => fn());      // even firing everything leaves it hidden.
        expect(blocked.style.display).toBe('none');
    });
});

describe('shim extra branches (coverage)', () => {
    it('treats a window whose origin read throws as opaque', () => {
        const win = { get origin() { throw new Error('blocked'); } };
        expect(shim.isSandboxedOpaque(win)).toBe(true);
    });

    it('resolves per-iDevice scores from its own document on suspend_data', () => {
        document.body.innerHTML = '<div class="idevice_node" id="ide-x"></div>';
        const win = makeFakeWin();
        activateAnswered(win);
        deliver(win, { source: win.parent, data: { type: 'scorm', action: 'config', nonce: 'N' } });
        win.API.LMSSetValue('cmi.suspend_data', '1. "Q"; Score: 60%; Weight: 30%');
        win.API.LMSCommit();
        const tracks = win.postedToParent.filter((m) => m.action === 'track');
        expect(tracks.length).toBeGreaterThan(0);
        expect(tracks[tracks.length - 1].itemscores).toEqual({ 'ide-x': { scorepct: 60, weighted: 30, title: 'Q' } });
    });
});

describe('relay init wiring (coverage)', () => {
    it('init registers message + pagehide listeners (and starts the watchdog)', () => {
        const events = {};
        const win = { addEventListener: (t, fn) => { events[t] = fn; }, setTimeout: () => 1, clearTimeout: () => {} };
        const doc = { getElementById: () => null };
        const r = relay.createRelay(
            { iframeid: 'x', nonce: 'N', blockedid: 'blk' },
            { document: doc, window: win, fetch: () => ({ catch: () => {} }) }
        );
        r.init();
        expect(typeof events.message).toBe('function');
        expect(typeof events.pagehide).toBe('function');
    });

    it('bootstrap init() creates a relay and starts it', () => {
        const r = relay.init({ iframeid: 'x', nonce: 'N' });
        expect(typeof r.onMessage).toBe('function');
        expect(typeof r.postTrack).toBe('function');
    });
});
