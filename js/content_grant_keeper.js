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
 * Keeps the grant the package frame reads its files with alive while this page is open.
 *
 * The grant in the frame's URL runs out within two hours (classes/local/content_grant.php).
 * Shortly before, this page asks Moodle for more time over its own session, so the URL
 * stays the same and nothing in the package is loaded again. When Moodle will not give
 * it (the session ended, the content was replaced) the learner is told to reload the
 * page instead of finding images and further pages missing.
 *
 * Runs in the trusted activity page (view.php), never in the package. The session key
 * is in config.serviceurl and stays here.
 *
 * Moodle says how long the grant has left, never when it ends: a learner's clock that is
 * wrong by an hour must not make this page think the grant is dead, or ask without pause.
 *
 * @module     mod_exelearning/content_grant_keeper
 * @copyright  2026 ATE (Área de Tecnología Educativa)
 * @license    http://www.gnu.org/copyleft/gpl.html GNU GPL v3 or later
 */
(function (root) {
    'use strict';

    /**
     * @param {{iframeid: string, noticeid: string, cmid: number, lifetime: number,
     *          margin: number, retry: number, serviceurl: string}} config Times in seconds.
     * @returns {{stop: function}|null} Null when the frame carries no grant.
     */
    function keep(config) {
        var doc = root.document;
        var frame = doc.getElementById(config.iframeid);
        var match = frame && /\/content\.php\/([A-Za-z0-9]+)\//.exec(frame.getAttribute('src') || '');
        if (!match) {
            return null;
        }
        var token = match[1];
        var timer = null;
        var stopped = false;
        var renewing = false;

        function now() {
            return Date.now() / 1000;
        }
        // On this page's own clock, which only has to keep counting.
        var until = now() + config.lifetime;

        function tell(expired) {
            var notice = doc.getElementById(config.noticeid);
            if (notice) {
                notice.style.display = expired ? '' : 'none';
            }
        }

        function wait(seconds) {
            root.clearTimeout(timer);
            if (!stopped) {
                timer = root.setTimeout(renew, Math.max(seconds, 0) * 1000);
            }
        }

        function schedule(least) {
            wait(Math.max(until - config.margin - now(), least || 0));
        }

        function renew() {
            renewing = true;
            root.fetch(config.serviceurl, {
                method: 'POST',
                credentials: 'same-origin',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify([{
                    index: 0,
                    methodname: 'mod_exelearning_renew_content_grant',
                    args: {cmid: config.cmid, token: token}
                }])
            }).then(function (response) {
                return response.json();
            }).then(function (answers) {
                renewing = false;
                if (stopped) { return; }
                var data = answers && answers[0] && !answers[0].error && answers[0].data;
                if (data && data.lifetime > 0) {
                    until = now() + data.lifetime;
                    tell(false);
                    // Never at once: an answer is not followed by the same question.
                    schedule(config.retry);
                } else {
                    // Moodle answered and said no: asking again would change nothing.
                    stop();
                    tell(true);
                }
            }).catch(function () {
                renewing = false;
                if (stopped) { return; }
                // No answer at all. The grant may still have time; say so only once it has not.
                tell(now() >= until);
                wait(config.retry);
            });
        }

        // A sleeping laptop fires no timers: look again when the page is back.
        function onVisible() {
            if (!doc.hidden && !renewing) {
                schedule();
            }
        }
        doc.addEventListener('visibilitychange', onVisible);
        schedule();

        function stop() {
            stopped = true;
            root.clearTimeout(timer);
            doc.removeEventListener('visibilitychange', onVisible);
        }

        return {stop: stop};
    }

    root.exeContentGrant = {keep: keep};
})(typeof window !== 'undefined' ? window : this);
