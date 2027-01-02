<?php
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
 * The grant a package frame reads its own files with.
 *
 * @package    mod_exelearning
 * @copyright  2026 ATE (Área de Tecnología Educativa)
 * @license    http://www.gnu.org/copyleft/gpl.html GNU GPL v3 or later
 */

namespace mod_exelearning\local;

use moodle_url;
use stdClass;

/**
 * A short-lived, read-only grant for the files of one revision of one activity.
 *
 * The package runs in an opaque origin, so it cannot rely on the session cookie and the
 * credential has to ride in the URL — where the package's own script can read it. What
 * that credential opens is therefore what a hostile package can reach: the files the
 * frame was given anyway, and nothing else. It is a core user key whose script names the
 * revision and whose instance is the activity, redeemed only by content.php, which serves
 * the `content` area of that activity and re-checks mod/exelearning:view on every request.
 *
 * Every Moodle session has grants of its own, and they end with it: logging out removes
 * them at once ({@see self::session_ended()}), and a session that ends any other way can
 * no longer renew them, so they run out within two hours. The key's script carries a
 * one-way mark of the session for that. The session id itself is a credential for the
 * whole site and is neither stored nor put in the URL.
 *
 * Both halves live here so the binding is reviewable in one place: {@see self::url()}
 * mints, {@see self::parse()} and {@see self::stored_script()} are what content.php
 * redeems with.
 */
final class content_grant {
    /** Completed by the revision and the session's mark. */
    private const SCRIPT = 'mod_exelearning/content/';

    /**
     * The key script a grant for this revision, made in this session, is stored under.
     *
     * @param int $revision The package revision.
     * @param string $sessionid The Moodle session id.
     * @return string
     */
    private static function script(int $revision, string $sessionid): string {
        return self::SCRIPT . $revision . '/' . self::mark($sessionid);
    }

    /**
     * What a row keeps of the session it was made in: enough to find the row again from
     * the session id, and nothing the session id could be worked out from.
     *
     * @param string $sessionid The Moodle session id.
     * @return string 32 hexadecimal characters.
     */
    private static function mark(string $sessionid): string {
        return substr(hash('sha256', $sessionid), 0, 32);
    }

    /**
     * When a grant made or renewed now runs out: between one and two hours from now.
     *
     * @param int $now The current time.
     * @return int
     */
    public static function expiry(int $now): int {
        return (intdiv($now, HOURSECS) + 2) * HOURSECS;
    }

    /**
     * The URL of the package's first page, carrying a grant for this viewer's session.
     *
     * The grant expires between one and two hours from now. Rounding to the hour means
     * the same session gets the same URL for the rest of that hour, so the browser's
     * cache of the package survives a reload.
     *
     * It is not bound to an IP address. Script in the package can send the URL anywhere,
     * but what it opens is the package that script came in, so a replayed URL gains
     * nobody anything the frame was not already given; and such a binding costs real
     * viewers the activity whenever their address changes mid-session (a phone leaving
     * Wi-Fi, IPv4 and IPv6 used in turn, a school proxy with several addresses).
     * docs/TRACKING.md, "Residual risk", weighs the two.
     *
     * The first path segment is the key and the row it is in ("{row}x{key}"): content.php
     * has only the path to go by, and the row is how it finds the script to redeem the
     * key under without searching.
     *
     * @param int $cmid The course module the package belongs to.
     * @param int $revision The package revision being shown.
     * @param int $userid The viewer.
     * @param int|null $now The current time, for a caller that also needs {@see self::expiry()}.
     * @param string|null $sessionid The viewer's Moodle session; the current one by default.
     * @param string $page The package page to open, relative to the package's root; '' for
     *        the root itself, which every page of the package is served under.
     * @return moodle_url
     */
    public static function url(
        int $cmid,
        int $revision,
        int $userid,
        ?int $now = null,
        ?string $sessionid = null,
        string $page = 'index.html'
    ): moodle_url {
        global $DB;

        $now = $now ?? time();
        // This viewer's expired grants go as a new one is made, so the table holds what
        // is in use and not a row for every hour anybody ever opened an activity.
        $DB->delete_records_select(
            'user_private_key',
            'userid = :userid AND validuntil < :now AND ' . $DB->sql_like('script', ':script'),
            ['userid' => $userid, 'now' => $now, 'script' => $DB->sql_like_escape(self::SCRIPT) . '%']
        );
        $script = self::script($revision, $sessionid ?? (string) session_id());
        $key = get_user_key($script, $userid, $cmid, null, self::expiry($now));
        $id = $DB->get_field('user_private_key', 'id', ['script' => $script, 'value' => $key], MUST_EXIST);
        $path = implode('/', array_map('rawurlencode', explode('/', $page)));
        return new moodle_url("/mod/exelearning/content.php/{$id}x{$key}/{$cmid}/{$revision}/{$path}");
    }

    /**
     * Gives the grant an open page is using more time.
     *
     * The page asks, for its own viewer, over its authenticated session, shortly before
     * the grant runs out. The frame's URL stays the same, so nothing in the package is
     * loaded again and the learner loses nothing. A grant for a revision that is no
     * longer the one asked about finds no row here: what it opened has been replaced,
     * and the page has to be loaded again. So does a grant made in another session:
     * only the session a grant belongs to keeps it alive.
     *
     * @param string $token The grant in the frame's URL.
     * @param int $cmid The course module the page shows.
     * @param int $revision The revision that is published now.
     * @param int $userid The viewer asking.
     * @param string|null $sessionid The session asking; the current one by default.
     * @return int|null The new expiry, or null when this is not that session's grant for that revision.
     */
    public static function renew(string $token, int $cmid, int $revision, int $userid, ?string $sessionid = null): ?int {
        global $DB;

        $grant = self::split($token);
        if ($grant === null) {
            return null;
        }
        $id = $DB->get_field('user_private_key', 'id', [
            'id' => $grant[0],
            'value' => $grant[1],
            'script' => self::script($revision, $sessionid ?? (string) session_id()),
            'instance' => $cmid,
            'userid' => $userid,
        ]);
        if (!$id) {
            return null;
        }
        $until = self::expiry(time());
        $DB->set_field('user_private_key', 'validuntil', $until, ['id' => $id]);
        return $until;
    }

    /**
     * Ends the grants of a session whose user has logged out.
     *
     * The viewer's other sessions keep theirs: another browser or device goes on showing
     * its activity. A session that ends without logging out (it timed out, an
     * administrator ended it, the password changed) raises no event; its grants are no
     * longer renewed and run out within two hours.
     *
     * @param \core\event\user_loggedout $event
     */
    public static function session_ended(\core\event\user_loggedout $event): void {
        global $DB;

        $sessionid = (string) ($event->other['sessionid'] ?? '');
        if ($sessionid === '') {
            return;
        }
        $DB->delete_records_select(
            'user_private_key',
            'userid = :userid AND ' . $DB->sql_like('script', ':script'),
            ['userid' => $event->userid, 'script' => $DB->sql_like_escape(self::SCRIPT) . '%/' . self::mark($sessionid)]
        );
    }

    /**
     * The script the key a request names is stored under, for core to redeem it with.
     *
     * By the row the path names, so it is one read by primary key however many keys the
     * site holds. Only a grant for the revision the path names is answered for: the row
     * of any other key (the viewer's site-wide file key, say) gives nothing to redeem
     * with. Whether the key is that row's, the activity is that key's and it has not
     * expired is then core's to check (require_user_key_login()).
     *
     * @param stdClass $request What {@see self::parse()} read.
     * @return string The script, or '' when the row is not a grant for that revision.
     */
    public static function stored_script(stdClass $request): string {
        global $DB;

        $script = (string) $DB->get_field('user_private_key', 'script', ['id' => $request->keyid]);
        return str_starts_with($script, self::SCRIPT . $request->revision . '/') ? $script : '';
    }

    /**
     * Reads a request path of content.php: /{row}x{key}/{cmid}/{revision}/{file path}.
     *
     * @param string $path The path after the script name.
     * @return stdClass|null {token, keyid, key, cmid, revision, args}, or null when it is not such a path.
     */
    public static function parse(string $path): ?stdClass {
        $parts = explode('/', ltrim($path, '/'));
        if (count($parts) < 4) {
            return null;
        }
        [$token, $cmid, $revision] = $parts;
        $grant = self::split($token);
        if ($grant === null || !ctype_digit($cmid) || !ctype_digit($revision)) {
            return null;
        }
        return (object) [
            'token' => $token,
            'keyid' => $grant[0],
            'key' => $grant[1],
            'cmid' => (int) $cmid,
            'revision' => (int) $revision,
            'args' => array_slice($parts, 3),
        ];
    }

    /**
     * The row and the key in the first segment of a path.
     *
     * @param string $token "{row}x{key}".
     * @return array{int,string}|null
     */
    private static function split(string $token): ?array {
        return preg_match('/^(\d{1,18})x([A-Za-z0-9]+)$/', $token, $found) ? [(int) $found[1], $found[2]] : null;
    }
}
