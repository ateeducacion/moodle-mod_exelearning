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
 * Serves the files of one package revision to the opaque frame that shows it.
 *
 * Route: GET /mod/exelearning/content.php/{grant}/{cmid}/{revision}/<path...>
 *
 * The frame has no origin and cannot rely on a cookie: the grant in the path is its only
 * credential (\mod_exelearning\local\content_grant). It opens the `content` area of
 * that activity at that revision and nothing else: no other file area, activity or
 * component can be named here. Everything past the grant is the ordinary serving path,
 * exelearning_pluginfile(), which checks mod/exelearning:view again and sends the
 * sandboxing response headers (player_iframe::content_headers()).
 *
 * @package    mod_exelearning
 * @copyright  2026 ATE (Área de Tecnología Educativa)
 * @license    http://www.gnu.org/copyleft/gpl.html GNU GPL v3 or later
 */

// The grant is the credential. A session cookie must neither be needed nor change the
// answer, and none may be set on a response an untrusted document receives.
define('NO_MOODLE_COOKIES', true);

// File bytes: a debugging notice must not be written into them.
define('NO_DEBUG_DISPLAY', true);

require(__DIR__ . '/../../config.php');
require_once($CFG->libdir . '/filelib.php');
require_once(__DIR__ . '/lib.php');

use mod_exelearning\local\content_grant;

// An opaque document is cross-origin to its own files: its fonts, module scripts and
// fetches are refused without this. It gives away nothing the URL does not already
// give, since the request carries no credential but the grant in its path.
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Headers: range');
header('Access-Control-Expose-Headers: Content-Range');

$request = content_grant::parse((string) get_file_argument());
if ($request === null) {
    send_file_not_found();
}

// Becomes the grant's viewer for this request, or stops: unknown, expired, or made for
// another activity or revision than the path names. The row the path names says which
// script the key was made for (it carries a mark of the session, which the path does
// not); core then checks the key against it.
try {
    require_user_key_login(content_grant::stored_script($request), $request->cmid, $request->key);
} catch (moodle_exception $e) {
    // The page that holds the frame tells the learner in full (content_grant_keeper.js).
    // What is asked for here gets one line and nothing of Moodle's own pages, sandboxed
    // like every other response to the frame.
    http_response_code(403);
    header('Content-Type: text/html; charset=utf-8');
    header('Content-Security-Policy: sandbox');
    header('X-Content-Type-Options: nosniff');
    header('Referrer-Policy: no-referrer');
    header('Cache-Control: no-store');
    echo '<!DOCTYPE html><meta charset="utf-8"><p>' . s(get_string('contentgrantexpired', 'mod_exelearning')) . '</p>';
    die;
}

[$course, $cm] = get_course_and_cm_from_cmid($request->cmid, 'exelearning');
exelearning_pluginfile(
    $course,
    $cm,
    context_module::instance($cm->id),
    'content',
    array_merge([$request->revision], $request->args),
    false
);
send_file_not_found();
