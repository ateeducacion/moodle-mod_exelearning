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

// A package page in the opaque frame has no web storage: reading it throws, and
// eXeLearning's own scripts read it as they load. This plugin has no storage of its own
// to give the page: the vendored external-media child, the first script the injector
// puts in every package page, gives it one in memory. That is the child's doing, tested
// where it is built; this is the plugin's side of it, so a re-vendored child that no
// longer does it fails here and not in a learner's browser.
// globals (describe/it/expect) come from vitest.config.mjs.

describe('web storage in a package page of the opaque frame', () => {
    it('is given by the vendored child, the first script the page loads', async () => {
        for (const name of ['localStorage', 'sessionStorage']) {
            Object.defineProperty(window, name, {
                configurable: true,
                get() { throw new DOMException('The operation is insecure.', 'SecurityError'); },
            });
        }

        await import('../../js/exe_external_media/exe-external-media-child.min.js');

        window.localStorage.setItem('exe-teacher', '1');
        expect(window.localStorage.getItem('exe-teacher')).toBe('1');
        window.sessionStorage.setItem('page', '2');
        expect(window.sessionStorage.getItem('page')).toBe('2');
    });
});
