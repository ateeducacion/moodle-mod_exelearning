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
 * Lightweight bridge between embedded eXeLearning editor and Moodle modal.
 *
 * A plain script that editor/index.php injects into the editor iframe, where there
 * is no RequireJS. It must not live in amd/: Moodle bundles every amd/build file
 * into the RequireJS bundle of every page, and a file without define() corrupts it.
 *
 * @copyright   2025 eXeLearning
 * @license     http://www.gnu.org/copyleft/gpl.html GNU GPL v3 or later
 */

(function() {
    'use strict';

    const targetOrigin = window.__EXE_EMBEDDING_CONFIG__?.parentOrigin;
    if (!targetOrigin || window.parent === window) {
        return;
    }

    document.addEventListener('keydown', function(event) {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
            event.preventDefault();
            window.parent.postMessage({source: 'exeweb-editor', type: 'request-save'}, targetOrigin);
        }
    });
})();
