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

import '../../js/content_grant_keeper.js';

describe('keeping the package frame\'s grant alive (js/content_grant_keeper.js)', () => {
    // A learner's clock, an hour and a half wrong: nothing here may depend on it agreeing
    // with the server's, so the server only ever says how long is left.
    const START = Date.UTC(2026, 11, 13, 12, 0) / 1000;
    let fetchMock;
    let answer;
    let keeper;

    const config = () => ({
        iframeid: 'exelearningobject',
        noticeid: 'exelearning-grant-expired',
        cmid: 42,
        lifetime: 5400,
        margin: 300,
        retry: 30,
        serviceurl: 'https://moodle.test/lib/ajax/service.php?sesskey=abc',
    });
    const notice = () => document.getElementById('exelearning-grant-expired');
    const shown = () => notice().style.display !== 'none';
    const sent = () => JSON.parse(fetchMock.mock.calls.at(-1)[1].body)[0];
    const advance = (seconds) => vi.advanceTimersByTimeAsync(seconds * 1000);

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(START * 1000);
        // The frame's URL is only read here: do not let the test DOM go and fetch it.
        window.happyDOM.settings.disableIframePageLoading = true;
        document.body.innerHTML = '<div id="exelearning-grant-expired" style="display:none"></div>'
            + '<iframe id="exelearningobject" src="https://moodle.test/mod/exelearning/content.php/tok123/42/7/index.html">'
            + '</iframe>';
        answer = () => Promise.resolve({json: () => Promise.resolve([{error: false, data: {lifetime: 3900}}])});
        fetchMock = vi.fn((...args) => answer(...args));
        vi.stubGlobal('fetch', fetchMock);
    });
    afterEach(() => {
        keeper?.stop();
        keeper = null;
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('asks for nothing while the grant has time left', async () => {
        keeper = window.exeContentGrant.keep(config());
        await advance(5400 - 301);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('asks for more time shortly before the grant runs out, naming the grant in the frame', async () => {
        keeper = window.exeContentGrant.keep(config());
        await advance(5400 - 300);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toBe(config().serviceurl);
        expect(sent()).toMatchObject({
            methodname: 'mod_exelearning_renew_content_grant',
            args: {cmid: 42, token: 'tok123'},
        });
        expect(shown()).toBe(false);
    });

    it('keeps doing so for as long as the page is open', async () => {
        keeper = window.exeContentGrant.keep(config());
        await advance(5400 - 300);
        await advance(3900 - 300);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('never asks again at once, whatever the answer says is left', async () => {
        answer = () => Promise.resolve({json: () => Promise.resolve([{error: false, data: {lifetime: 200}}])});
        keeper = window.exeContentGrant.keep(config());
        await advance(5400 - 300);
        await advance(29);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        await advance(1);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('tells the learner to reload when Moodle will not extend it', async () => {
        answer = () => Promise.resolve({json: () => Promise.resolve([{error: false, data: {lifetime: 0}}])});
        keeper = window.exeContentGrant.keep(config());
        await advance(5400 - 300);
        expect(shown()).toBe(true);
        await advance(7200);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('tells the learner to reload when the session is gone', async () => {
        answer = () => Promise.resolve({json: () => Promise.resolve([{error: true, exception: {errorcode: 'servicerequireslogin'}}])});
        keeper = window.exeContentGrant.keep(config());
        await advance(5400 - 300);
        expect(shown()).toBe(true);
    });

    it('tries again when the network is down, and says nothing while the grant still works', async () => {
        answer = () => Promise.reject(new TypeError('offline'));
        keeper = window.exeContentGrant.keep(config());
        await advance(5400 - 300);
        expect(shown()).toBe(false);
        answer = () => Promise.resolve({json: () => Promise.resolve([{error: false, data: {lifetime: 3900}}])});
        await advance(30);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(shown()).toBe(false);
    });

    it('says so once the grant has run out with the network still down, and recovers when it returns', async () => {
        answer = () => Promise.reject(new TypeError('offline'));
        keeper = window.exeContentGrant.keep(config());
        await advance(5400 + 1);
        expect(shown()).toBe(true);
        answer = () => Promise.resolve({json: () => Promise.resolve([{error: false, data: {lifetime: 7200}}])});
        await advance(30);
        expect(shown()).toBe(false);
    });

    it('asks at once when the page comes back after the time has passed (a laptop that slept)', async () => {
        keeper = window.exeContentGrant.keep(config());
        vi.setSystemTime((START + 5400 + 600) * 1000);
        document.dispatchEvent(new Event('visibilitychange'));
        await advance(0);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('stops asking once stopped', async () => {
        keeper = window.exeContentGrant.keep(config());
        keeper.stop();
        await advance(7200);
        document.dispatchEvent(new Event('visibilitychange'));
        await advance(0);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('waits for the pending renewal when visibility changes during a slow request', async () => {
        let finish;
        answer = () => new Promise(resolve => { finish = resolve; });
        keeper = window.exeContentGrant.keep(config());
        await advance(5100);
        document.dispatchEvent(new Event('visibilitychange'));
        await advance(0);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        finish({ json: async () => [{ error: false, data: { lifetime: 3600 } }] });
        await advance(3300);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('ignores a late refusal after the old grant keeper has been stopped', async () => {
        let finish;
        answer = () => new Promise(resolve => { finish = resolve; });
        keeper = window.exeContentGrant.keep(config());
        await advance(5100);
        keeper.stop();
        finish({ json: async () => [{ error: true }] });
        await advance(0);
        expect(shown()).toBe(false);
    });

    it('does nothing for a frame that is not served with a grant', () => {
        document.getElementById('exelearningobject').setAttribute('src', 'https://moodle.test/pluginfile.php/9/x/index.html');
        expect(window.exeContentGrant.keep(config())).toBeNull();
    });
});
