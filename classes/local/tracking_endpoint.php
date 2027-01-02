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
 * Web contract of the tracking endpoint (SEC-04).
 *
 * @package    mod_exelearning
 * @copyright  2026 ATE (Área de Tecnología Educativa)
 * @license    http://www.gnu.org/copyleft/gpl.html GNU GPL v3 or later
 */

namespace mod_exelearning\local;

use moodle_exception;
use moodle_url;

/**
 * Builds the browser-side tracker configuration and authenticates the requests it sends.
 *
 * Both halves of the same contract live here so the security invariant is reviewable in
 * one place: the session key travels in the JSON body of the POST, never in the endpoint
 * URL. A query-string sesskey is recorded verbatim by web-server access logs, reverse
 * proxies, browser history and diagnostic tooling, which turns a routine log dump into a
 * set of usable CSRF tokens; a POST body is not logged by any of them (SEC-04).
 *
 * The client side is js/scorm_bridge_relay.js, which puts the key in the body it builds; the
 * server side is {@see self::require_body_sesskey()}, called by track.php after decoding
 * that body.
 */
final class tracking_endpoint {
    /**
     * Submit a full score buffer after track.php has checked login, sesskey and capabilities.
     *
     * A beacon and an earlier fetch can arrive out of order. Moodle holds the
     * session write lock for all of track.php. Remember a bounded receipt per
     * view only after persistence, without storing CMI values or credentials.
     * Other tabs still merge their answers under the user lock (DEC-193-01).
     *
     * @param \stdClass $exe Activity instance.
     * @param \stdClass $course Course.
     * @param \stdClass $cm Course module.
     * @param int $userid Authenticated learner.
     * @param array $payload Decoded tracker request.
     * @param bool $ispreview Whether this is an authorised teacher preview.
     * @return array Result for the relay.
     */
    public static function commit(
        \stdClass $exe,
        \stdClass $course,
        \stdClass $cm,
        int $userid,
        array $payload,
        bool $ispreview
    ): array {
        global $SESSION;

        $view = $payload['view'] ?? null;
        $sequence = $payload['sequence'] ?? null;
        $token = $payload['session'] ?? null;
        // Older clients, location reports and session touches have no sequence.
        if (
            $ispreview || empty($exe->gradeenabled) || !empty($exe->migrating)
            || !is_string($view) || !preg_match('/^[a-zA-Z0-9]{32}$/D', $view)
            || !is_string($token) || !preg_match('/^[a-zA-Z0-9_-]{1,40}$/D', $token)
            || !is_int($sequence) || $sequence < 1
        ) {
            return track::ingest($exe, $course, $cm, $userid, $payload, $ispreview);
        }

        $key = hash('sha256', "{$exe->id}:{$exe->revision}:{$userid}:{$token}:{$view}");
        $receipts = $SESSION->mod_exelearning_receipts ?? [];
        $last = $receipts[$key] ?? null;
        $digest = hash('sha256', serialize($payload));
        if ($last && $sequence <= $last['sequence']) {
            if (resume::session_revoked((int) $exe->id, $userid, $token)) {
                return ['ok' => false, 'error' => 'attemptdeleted'];
            }
            if ($sequence < $last['sequence']) {
                return ['ok' => true, 'noop' => true];
            }
            // Only an exact retry can use the earlier acknowledgement.
            return $digest === $last['digest']
                ? ['ok' => $last['ok'], 'attempt' => $last['attempt']]
                : ['ok' => false, 'error' => 'sequenceconflict'];
        }

        $result = track::ingest($exe, $course, $cm, $userid, $payload, $ispreview);
        if (isset($result['attempt'])) {
            unset($receipts[$key]);
            $receipts[$key] = [
                'sequence' => $sequence, 'digest' => $digest, 'ok' => $result['ok'], 'attempt' => $result['attempt'],
            ];
            $SESSION->mod_exelearning_receipts = array_slice($receipts, -32, null, true);
        }
        return $result;
    }

    /**
     * Confirms the session key carried in a decoded JSON request body.
     *
     * Replaces require_sesskey() in the tracking endpoint: that helper reads the key
     * from the request parameters, which is exactly where it must no longer be. An
     * absent, empty or non-string value is rejected before calling confirm_sesskey(),
     * because confirm_sesskey() falls back to required_param('sesskey') when given an
     * empty value and would read the query string again.
     *
     * @param array $payload Decoded JSON request body.
     * @return void
     * @throws moodle_exception invalidsesskey when the key is absent, malformed or stale.
     */
    public static function require_body_sesskey(array $payload): void {
        $sesskey = (isset($payload['sesskey']) && is_string($payload['sesskey'])) ? $payload['sesskey'] : '';
        if ($sesskey === '' || !confirm_sesskey($sesskey)) {
            throw new moodle_exception('invalidsesskey');
        }
    }

    /**
     * Stores the package page a learner moved to and says what became of it (DEC-193-01).
     *
     * The viewer sends the position in its own request and sends it again, a few
     * times, until the answer says it need not: "stored"; "invalid" when it is not a
     * page of the package, which no retry changes; "ignored" for a preview or the
     * guest account, which leave no trace. A failure to store it (the learner's lock
     * stayed held) is thrown, and the error answer leaves the viewer to try again.
     *
     * @param \stdClass $exe The exelearning instance record.
     * @param \context $context The activity context.
     * @param int $userid The user the request is from.
     * @param array $payload The decoded request body.
     * @param bool $ispreview Whether the request is an authorised preview.
     * @return string|null What became of the position, or null when the request names none.
     */
    public static function store_location(
        \stdClass $exe,
        \context $context,
        int $userid,
        array $payload,
        bool $ispreview
    ): ?string {
        if (!isset($payload['location']) || !is_string($payload['location'])) {
            return null;
        }
        if ($ispreview || isguestuser($userid)) {
            return 'ignored';
        }
        return resume::save_location($exe, $context, $userid, $payload['location']) ? 'stored' : 'invalid';
    }

    /**
     * The HTTP status of a commit's answer.
     *
     * The attempt cap is a conflict (409), which no retry changes. A commit refused
     * because the learner's lock stayed held, or because the activity is still being
     * migrated, recorded nothing (503): the viewer keeps it and sends it again. Every
     * other answer, refused or not, is a 200 whose body says what became of the commit.
     *
     * @param array $result What track::ingest() returned.
     * @return int
     */
    public static function http_status(array $result): int {
        return match ($result['error'] ?? null) {
            'maxattemptsreached' => 409,
            'locktimeout', 'migrating' => 503,
            default => 200,
        };
    }

    /**
     * Builds the config for the trusted relay in js/scorm_bridge_relay.js.
     *
     * @param int $cmid Course module id.
     * @param string $mode grading|preview (DEC-0-06).
     * @param string $session Attempt token, groups the writes of one attempt: a new one
     *        per page load, or the stored one when the visit continues an attempt.
     * @param array $resume Content base URL, remembered page and active package
     *        hash (DEC-193-01). Empty when the visit resumes nothing.
     * @return array Config, JSON-encoded by the caller into the page.
     */
    public static function scorm_config(int $cmid, string $mode, string $session, array $resume = []): array {
        // The request's own identity comes first, so nothing in $resume can replace it.
        return [
            'cmid'     => $cmid,
            'trackurl' => self::endpoint_url('track.php', $cmid, $mode),
            'session'  => $session,
            'sesskey'  => sesskey(),
        ] + $resume;
    }

    /**
     * Builds a tracking endpoint URL, which carries routing parameters only.
     *
     * @param string $script Endpoint file name.
     * @param int $cmid Course module id.
     * @param string $mode grading|preview.
     * @return string Absolute URL with no session key in it.
     */
    private static function endpoint_url(string $script, int $cmid, string $mode): string {
        return (new moodle_url('/mod/exelearning/' . $script, ['id' => $cmid, 'mode' => $mode]))->out(false);
    }
}
