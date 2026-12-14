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

// The bundle that view.php puts on the activity page, not a copy of its logic, and
// the script that starts it there.
import '../../js/exe_external_media/exe-external-media-host.min.js';
import '../../js/external_media_boot.js';

describe('external media on the activity page (the vendored bundle)', () => {
    let handles;
    let attach;

    beforeEach(() => {
        document.body.innerHTML = '<iframe id="exelearningobject"></iframe>';
        handles = [];
        const original = window.exeExternalMediaHost.attach;
        attach = vi.spyOn(window.exeExternalMediaHost, 'attach').mockImplementation((...args) => {
            const handle = original(...args);
            handle.detach = vi.fn(handle.detach);
            handles.push(handle);
            return handle;
        });
    });
    afterEach(() => { vi.restoreAllMocks(); });

    it('attaches the host to the package frame, and to no other', () => {
        document.body.innerHTML = '<iframe id="other"></iframe><iframe id="exelearningobject"></iframe>';
        window.exeLearningExternalMedia.init({ mode: 'strict' });
        expect(attach).toHaveBeenCalledTimes(1);
        expect(attach.mock.calls[0][0]).toBe(document.getElementById('exelearningobject'));
    });

    // The embedmode setting: the providers the bundle knows in strict mode, anything
    // unrelated over https once the administrator opened it. Anything else is strict.
    // The site names no providers of its own: which there are is the bundle's to know.
    it('tells the host what this site lets a package show', () => {
        window.exeLearningExternalMedia.init({ mode: 'strict' });
        expect(attach.mock.calls[0][1].policy).toEqual({ strict: true });

        window.exeLearningExternalMedia.init({ mode: 'open' });
        expect(attach.mock.calls[1][1].policy).toEqual({ strict: false });

        window.exeLearningExternalMedia.init({});
        expect(attach.mock.calls[2][1].policy.strict).toBe(true);
    });

    // What the package cannot show itself is shown by this page, in a panel of its
    // own beside the package frame (view.php renders the mount).
    it('gives the host the panel beside the frame, and the words to label it with', () => {
        document.body.innerHTML = '<iframe id="exelearningobject"></iframe><div id="exelearning-media"></div>';
        const strings = { 'Video player': 'Reproductor de vídeo' };

        window.exeLearningExternalMedia.init({ mode: 'open', strings });

        expect(attach.mock.calls[0][1].panel).toBe(document.getElementById('exelearning-media'));
        expect(attach.mock.calls[0][1].strings).toBe(strings);
    });

    it('keeps the panel when the editor closes what is playing', () => {
        document.body.innerHTML = '<iframe id="exelearningobject"></iframe><div id="exelearning-media"></div>';
        window.exeLearningExternalMedia.init({ mode: 'open' });

        window.exeMediaHost.closeAll();

        expect(attach.mock.calls[1][1].panel).toBe(document.getElementById('exelearning-media'));
    });

    // The editor overlay calls window.exeMediaHost.closeAll() before it opens, when
    // that is a function (amd/src/editor_modal.js). The bundle has no such call.
    it('lets the editor close what is playing, and goes on serving the package after', () => {
        window.exeLearningExternalMedia.init({ mode: 'open' });
        expect(typeof window.exeMediaHost.closeAll).toBe('function');

        window.exeMediaHost.closeAll();

        expect(handles[0].detach).toHaveBeenCalledTimes(1);
        // The editor may be closed without saving, which leaves this page as it was.
        expect(attach).toHaveBeenCalledTimes(2);
        expect(handles[1].detach).not.toHaveBeenCalled();
    });

    it('does nothing, and breaks nothing, on a page with no package frame', () => {
        document.body.innerHTML = '';
        window.exeLearningExternalMedia.init({ mode: 'strict' });

        expect(attach).not.toHaveBeenCalled();
        expect(() => window.exeMediaHost.closeAll()).not.toThrow();
    });
});
