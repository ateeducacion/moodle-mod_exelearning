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
 * Package sandbox policy and response headers.
 *
 * @package    mod_exelearning
 * @copyright  2026 ATE (Área de Tecnología Educativa)
 * @license    http://www.gnu.org/copyleft/gpl.html GNU GPL v3 or later
 */

namespace mod_exelearning\local\ui;

/**
 * The sandbox policy, the CSP and the response headers of the package frame.
 *
 * The author HTML and JavaScript of an `.elpx` package is always shown by view.php in a
 * sandboxed frame without allow-same-origin: the package runs in an opaque origin and
 * cannot read or change Moodle's DOM, cookies or session. It reads its own files with a
 * grant of its own (\mod_exelearning\local\content_grant), SCORM data crosses to the
 * page over a validated postMessage bridge (js/scorm_bridge_shim.js in the frame,
 * js/scorm_bridge_relay.js in the page, which keeps the session key and makes the
 * track.php request), and an external video plays in the page, in a player laid over
 * the frame.
 *
 * Kept here so the policy is unit-testable without rendering view.php. The decision and
 * what it weighs are in research/decisiones/adr/DEC-1-01.
 */
final class player_iframe {
    /** @var string Open embeds: the page shows any cross-origin https page a package asks for. */
    public const EMBED_OPEN = 'open';

    /** @var string Strict embeds (default): only the video providers the media bundle knows. */
    public const EMBED_STRICT = 'strict';

    /** @var string Strict CSP profile (default): the package loads nothing from outside this site. */
    public const CSP_STRICT = 'strict';

    /** @var string Compatible CSP profile: allows https: img/media/script for external assets. */
    public const CSP_COMPATIBLE = 'compatible';

    /** Start of a frame name that carries state for the script in the frame (STATE in js/scorm_bridge_shim.js). */
    public const STATE_PREFIX = 'exelearning-scorm:';

    /**
     * The name of the package frame.
     *
     * An opaque frame cannot ask this page for anything before its package starts, and a
     * package reads its earlier results as it starts. The frame's name is there from the
     * first script on, so what an unfinished attempt left behind (DEC-193-01) travels in
     * it, in the form js/scorm_bridge_shim.js keeps its own state in from then on. These
     * are the CMI values and results the package itself wrote; the attempt's token is not
     * among them.
     *
     * @param \stdClass|null $openattempt The attempt this visit continues in an opaque frame, if any.
     * @return string
     */
    public static function frame_name(?\stdClass $openattempt): string {
        if (!$openattempt) {
            return 'exelearningobject';
        }
        return self::STATE_PREFIX . json_encode([
            'resume' => ['cmi' => $openattempt->cmi, 'itemscores' => $openattempt->itemscores],
        ]);
    }

    /**
     * Sandbox token list for the (always opaque) package iframe.
     *
     * Deliberately OMITS allow-same-origin (forcing an opaque origin so the package cannot
     * reach Moodle's DOM/cookies/session), allow-top-navigation (a package must never change
     * the parent URL), allow-modals (alert/confirm/prompt UX traps) and
     * popup permissions. The viewer handles user-activated web links.
     * Activities such as quick questions still need scripts and forms.
     *
     * allow-downloads is kept too: without it the browser silently drops every download the
     * frame starts, i.e. <a download> links and the download-source-file iDevice's
     * "Download .elpx" button, which rebuilds the package in the browser
     * (exelearning/exelearning#2488). It is safe in the opaque frame: it only lets the frame
     * hand a file to the browser's download UI, grants no access to the parent page or to
     * same-origin cookies/storage, and browsers still gate a sandboxed frame's downloads on
     * user activation.
     *
     * @return string Space-separated sandbox token list.
     */
    public static function sandbox_tokens(): string {
        return 'allow-scripts allow-forms allow-downloads';
    }

    /**
     * Value of the allow attribute of the package iframe.
     *
     * The star: a bare `fullscreen` names the origin of the frame's address, and the
     * package has none. Chromium grants it either way, Firefox and Safari only like this,
     * and a game's own fullscreen button asks from inside the package.
     *
     * @return string The features the frame permits and to which origins.
     */
    public static function allow_features(): string {
        return 'fullscreen *';
    }

    /**
     * What external media the activity page agrees to show for the package when the
     * learner asks. The page shows it in place, in a player laid over the frame; the panel
     * beside the frame is the fallback for media that has no place in the package.
     * 'strict' (default) is the video providers the vendored media bundle knows, each
     * shown from an address the bundle rebuilds itself; 'open' is an explicit opt-in that
     * also shows any other cross-origin https page (framed by the page, so the same-origin
     * policy keeps it from Moodle). Any unset or unrecognised value is 'strict'.
     *
     * @return string self::EMBED_OPEN or self::EMBED_STRICT.
     */
    public static function embed_mode(): string {
        $value = get_config('mod_exelearning', 'embedmode');
        return ($value === self::EMBED_OPEN) ? self::EMBED_OPEN : self::EMBED_STRICT;
    }

    /**
     * The content CSP profile. 'strict' (default) lets the package load nothing from
     * outside this site, so author script has no ready channel to send out what it reads
     * (its own content, the learner's answers, the grant in its URL). 'compatible' opens
     * img/media/script to https: for content that loads external author assets
     * (third-party images, a MathJax CDN), which is weaker. Any unset or unrecognised
     * value is 'strict'.
     *
     * @return string self::CSP_STRICT or self::CSP_COMPATIBLE.
     */
    public static function csp_profile(): string {
        $value = get_config('mod_exelearning', 'cspprofile');
        return ($value === self::CSP_COMPATIBLE) ? self::CSP_COMPATIBLE : self::CSP_STRICT;
    }

    /**
     * Permissions-Policy header value for the embedded package.
     *
     * Denies hardware/sensor features the package never needs. `fullscreen` is
     * intentionally NOT denied: the iframe grants it via its allow= attribute and
     * iDevices use it. Sent by exelearning_pluginfile() with every package document.
     *
     * @return string The Permissions-Policy header value.
     */
    public static function permissions_policy(): string {
        return 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), '
            . 'bluetooth=(), hid=(), magnetometer=(), accelerometer=(), gyroscope=(), '
            . 'midi=(), display-capture=()';
    }

    /**
     * Content-Security-Policy header value for the embedded package.
     *
     * The package may load its own files and nothing else of this site: every source list
     * names the address content.php serves them from, never 'self' or the site's origin.
     * A frame without an origin can still send requests to the site that frames it. The
     * package has no business with the rest of Moodle, so nothing here depends on which
     * cookies a browser would send with them. A policy cannot confine navigation, which is
     * a GET.
     * Strict (default): object-src/base-uri closed, frame-ancestors 'self', and NO bare
     * https: in script/img/media-src to limit outbound requests. The package can
     * still disclose its own grant by navigating. Compatible opens img/media/script
     * to https: for content with external author images or a MathJax CDN, which is weaker.
     * frame-src is the package alone in BOTH profiles: an external frame cannot work inside
     * the sandbox anyway, the package shows a box with a button in its place, and the
     * activity page is what frames a provider, when the learner asks. Closed here, the
     * browser does not even request a provider's page while it parses the package.
     * The CSP-level `sandbox` keeps the document opaque even if its URL is opened
     * outside the iframe (a new tab), mirroring the iframe sandbox tokens (sandbox_tokens(),
     * so the two cannot drift and allow-downloads applies to the document itself). worker-src
     * allows blob: because the download-source-file iDevice compresses the rebuilt `.elpx`
     * with fflate in blob: workers; without it the worker falls back to script-src, is blocked,
     * and packages exported before exelearning/exelearning#2489 hang at "Processing... 100%".
     *
     * @param string $wwwroot This Moodle site's $CFG->wwwroot.
     * @param bool $embedded Whether an HTML resource has an opaque parent inside this course.
     * @return string The Content-Security-Policy header value.
     */
    public static function content_security_policy(string $wwwroot, bool $embedded = false): string {
        $own = rtrim($wwwroot, '/') . '/mod/exelearning/content.php/';
        if (self::csp_profile() === self::CSP_COMPATIBLE) {
            $scriptsrc = "script-src $own 'unsafe-inline' 'unsafe-eval' https:; ";
            $imgsrc = "img-src $own data: blob: https:; ";
            $mediasrc = "media-src $own data: blob: https:; ";
        } else {
            $scriptsrc = "script-src $own 'unsafe-inline' 'unsafe-eval'; ";
            $imgsrc = "img-src $own data: blob:; ";
            $mediasrc = "media-src $own data: blob:; ";
        }
        return "default-src $own; "
            . $scriptsrc
            . "style-src $own 'unsafe-inline'; "
            . $imgsrc
            . $mediasrc
            . "font-src $own data:; "
            . "connect-src $own; "
            . "worker-src $own blob:; "
            . "frame-src $own; "
            . "object-src 'none'; base-uri 'none'; form-action $own; "
            . ($embedded ? '' : "frame-ancestors 'self'; ")
            . 'sandbox ' . self::sandbox_tokens();
    }

    /**
     * Defense-in-depth response headers for a served package file.
     *
     * EVERY served file gets Referrer-Policy: no-referrer and
     * X-Content-Type-Options: nosniff. The content grant lives in the URL path, so
     * even a CSS/JS subresource that pulls a cross-origin image must not leak it via the
     * Referer header; and nosniff forces each file to be interpreted by its declared
     * Content-Type, so a package cannot smuggle executable HTML behind, e.g., a .pdf
     * path. The document-level Content-Security-Policy
     * and Permissions-Policy go with every file but a PDF. A browser runs script in HTML,
     * SVG and XML opened by their own URL (through pluginfile.php that is the Moodle origin,
     * with the session cookie), and the name does not say which files those are: Moodle
     * reads the content of a file whose extension it does not know and may send it as
     * HTML. Subresources ignore both headers, and a PDF is shown by the browser's own
     * viewer. The caller (exelearning_pluginfile) is just a header-emitting loop, since the
     * package always renders opaque. Keeping the decision and the values here makes them
     * unit-testable (the pluginfile callback that emits them exits via send_stored_file
     * and cannot be unit-tested directly).
     *
     * @param string $filename The stored path relative to the package root.
     * @param string $wwwroot This Moodle site's $CFG->wwwroot.
     * @return array Map of header name => value (empty when no headers apply).
     */
    public static function content_headers(string $filename, string $wwwroot): array {
        // Apply to every served package file (the grant rides in the URL for all of them).
        $headers = [
            'Referrer-Policy' => 'no-referrer',
            'X-Content-Type-Options' => 'nosniff',
        ];
        if (preg_match('~\.pdf$~i', $filename)) {
            return $headers;
        }
        // CSP + Permissions-Policy are document-level, and any other file may reach the
        // browser as a document.
        $headers['Permissions-Policy'] = self::permissions_policy();
        // An embedded website has an opaque course page as its parent, which cannot match 'self',
        // and so has any file the course frames that is not one of its own pages.
        $page = preg_match('~\.(html?|xhtml?|xht|svg|xml)$~i', $filename);
        $embedded = !$page
            || (str_starts_with($filename, 'content/resources/') && preg_match('~\.x?html?$|\.xht$~i', $filename));
        $headers['Content-Security-Policy'] = self::content_security_policy($wwwroot, $embedded);
        return $headers;
    }
}
