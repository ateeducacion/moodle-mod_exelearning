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
 * Authless opaque HTTP preview serving endpoint (capability URL).
 *
 * Serves the snapshot the editor uploaded for its opaque preview, over an
 * unguessable capability URL (docs/preview-serving-contract.md).
 *
 * Route: GET /mod/exelearning/preview.php/{previewId}/<path...>
 *   `previewId` is a server-minted UUID capability. No auth cookie is required or
 *   consulted (NO_MOODLE_COOKIES): the opaque preview iframe cannot be
 *   relied on to send one, so the route is gated purely on the unguessable previewId + idle TTL
 *   in the session store — the cookieless model the published package uses via
 *   content.php and its per-activity grant (\mod_exelearning\local\content_grant).
 *
 * All response logic (tiered Cache-Control, the sandbox
 * CSP whose sandbox is held to core's by a fixture, ETag/Range) lives in
 * \mod_exelearning\local\preview\serving; the store lives in snapshot_store. This
 * script only parses the capability URL and emits the computed response.
 *
 * @package    mod_exelearning
 * @copyright  2026 ATE (Área de Tecnología Educativa)
 * @license    http://www.gnu.org/copyleft/gpl.html GNU GPL v3 or later
 */

// Authless capability URL: never start a session or touch cookies. The previewId
// is the only credential; an auth cookie must not influence the response.
define('NO_MOODLE_COOKIES', true);

// Raw byte-exact body: suppress any debug notice/warning that would otherwise be
// prepended to the served preview/asset bytes (and could defeat the headers/CSP
// contract) on a site with $CFG->debugdisplay enabled. The standard pattern for
// Moodle's file-serving scripts.
define('NO_DEBUG_DISPLAY', true);

require(__DIR__ . '/../../config.php');

use mod_exelearning\local\preview\serving;
use mod_exelearning\local\preview\snapshot_store;

/**
 * Emit a serving response ({status, headers, body}) and stop. The hardening
 * headers ride on every response, 404s included.
 *
 * @param array $response Serving response with 'status', 'headers' and 'body' keys.
 * @return never
 */
function exelearning_preview_send(array $response): void {
    foreach ($response['headers'] as $name => $value) {
        header($name . ': ' . $value);
    }
    http_response_code($response['status']);
    // The body goes out as it is, so PHP must not announce a compressed one: flushed while
    // compression is on, its handler sends "Content-Encoding: gzip" and an empty stream, and
    // the bytes after that are not gzip. Core's byteserving_send_file() switches it off too.
    ini_set('zlib.output_compression', 'Off');
    // As readfile_accel() does before it sends a file: nothing may hold one in a buffer
    // on its way out. A handler such as zlib compression can only be flushed.
    while (ob_get_level()) {
        $handlers = ob_list_handlers();
        if (array_pop($handlers) === 'default output handler') {
            ob_end_clean();
        } else {
            ob_end_flush();
        }
    }
    serving::send_body($response);
    die;
}

// Slash arguments: PATH_INFO is "/{previewId}/{relpath}", read by serving::request_path().
$parsed = serving::parse_capability_path(serving::request_path($_SERVER));
$previewid = $parsed['previewid'];
$relpath = $parsed['relpath'];

// Invalid capability shape -> 404 (with base headers, no CSP).
if (!preg_match(serving::UUID_RE, $previewid)) {
    exelearning_preview_send(serving::not_found());
}

// Bare capability root ("/{previewId}" or "/{previewId}/") -> 302 to index.html,
// so the opaque iframe's base URL is the session directory and document bytes are
// never served from the bare URL. The Location is RELATIVE (resolved against the
// request URL) so it is correct under any $CFG->wwwroot subdirectory. Pure URL
// canonicalization, done before the session lookup; the redirected request
// resolves the session and resource.
if ($parsed['bareroot']) {
    $location = serving::bare_root_location($previewid, $parsed['trailingslash']);
    exelearning_preview_send(serving::redirect_to_index($location));
}

// Cookieless capability lookup: unknown or idle-expired snapshot -> 404. The
// lookup also pushes the idle clock back, so a preview in use never expires
// under the author.
$contentdir = snapshot_store::get_content_dir($previewid);
if ($contentdir === null) {
    exelearning_preview_send(serving::not_found());
}

$response = serving::serve($contentdir, $relpath, [
    'ifnonematch' => $_SERVER['HTTP_IF_NONE_MATCH'] ?? null,
    'head' => ($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'HEAD',
    'ifrange' => $_SERVER['HTTP_IF_RANGE'] ?? null,
    'range' => $_SERVER['HTTP_RANGE'] ?? null,
]);
exelearning_preview_send($response);
