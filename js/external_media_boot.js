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
 * Starts the external media host on the activity page.
 *
 * view.php inlines this after the vendored bundle
 * (js/exe_external_media/exe-external-media-host.min.js), which is not patched here.
 *
 * @copyright  2026 ATE (Área de Tecnología Educativa)
 * @license    http://www.gnu.org/copyleft/gpl.html GNU GPL v3 or later
 */
(function () {
    'use strict';

    /**
     * @param {Object} config {mode} what this site lets a package show (the embedmode
     *   setting), and {strings} the host labels its player panel with (its English
     *   text => ours).
     * @param {Window} [win] The activity page (default: the global window).
     */
    function init(config, win) {
        win = win || window;
        // Strict unless the administrator opened it: the providers the bundle knows,
        // and nothing else.
        var policy = { strict: config.mode !== 'open' };

        var media = null;
        function attach() {
            var frame = win.document.getElementById('exelearningobject');
            // What the package asks this page to show goes in the panel view.php
            // renders beside the frame, not over it: nothing has to follow the
            // package's layout, and a question in the package is never covered.
            var options = {
                panel: win.document.getElementById('exelearning-media'),
                strings: config.strings,
                policy: policy
            };
            media = frame ? win.exeExternalMediaHost.attach(frame, options) : null;
        }
        // The editor overlay closes what is playing before it opens, by this name
        // (amd/src/editor_modal.js). The bundle has no call for that: detaching the
        // host tears its player down, and a new host takes its place, because the
        // editor can be closed without saving and that leaves this page as it was.
        win.exeMediaHost = {
            closeAll: function () {
                if (media) { media.detach(); attach(); }
            }
        };
        // This runs before the package iframe exists in the page; the host needs the
        // element itself.
        if (win.document.readyState === 'loading') {
            win.document.addEventListener('DOMContentLoaded', attach);
        } else {
            attach();
        }
    }

    var exp = { init: init };
    // Test runner (Vitest/Node) consumes module.exports.
    if (typeof module !== 'undefined' && module.exports) { module.exports = exp; }
    // Browser bootstrap (view.php) consumes window.exeLearningExternalMedia.
    if (typeof window !== 'undefined') { window.exeLearningExternalMedia = exp; }
})();
