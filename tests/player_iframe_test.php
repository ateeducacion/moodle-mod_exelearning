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

namespace mod_exelearning;

use advanced_testcase;
use mod_exelearning\local\ui\player_iframe;

/**
 * Tests for the package sandbox policy and response headers.
 *
 * @package    mod_exelearning
 * @category   test
 * @copyright  2026 ATE (Área de Tecnología Educativa)
 * @license    http://www.gnu.org/copyleft/gpl.html GNU GPL v3 or later
 * @covers     \mod_exelearning\local\ui\player_iframe
 */
final class player_iframe_test extends advanced_testcase {
    /**
     * A stale development flag must not relax the iframe or direct document responses.
     */
    public function test_old_playground_flag_cannot_disable_isolation(): void {
        $this->resetAfterTest();
        $name = 'EXELEARNING_UNSAFE_LEGACY_IFRAME';
        $original = getenv($name);
        putenv($name . '=1');
        try {
            $tokens = 'allow-scripts allow-forms allow-downloads';
            $this->assertSame($tokens, player_iframe::sandbox_tokens());
            foreach ([player_iframe::CSP_STRICT, player_iframe::CSP_COMPATIBLE] as $profile) {
                set_config('cspprofile', $profile, 'mod_exelearning');
                foreach (['index.html', 'image.svg', 'file.xml'] as $file) {
                    $headers = player_iframe::content_headers($file, 'https://moodle.example.net');
                    $csp = $headers['Content-Security-Policy'];
                    $this->assertStringContainsString('default-src https://moodle.example.net/mod/exelearning/content.php/', $csp);
                    $this->assertStringEndsWith('; sandbox ' . $tokens, $csp);
                }
            }
        } finally {
            putenv($original === false ? $name : $name . '=' . $original);
        }
    }

    /**
     * The package always runs in an opaque origin: the sandbox tokens MUST drop
     * allow-same-origin and popup permissions, keep the scripts and forms
     * the iDevices need plus allow-downloads (without it the browser drops the package's
     * downloads, e.g. the "Download .elpx" button), and never grant top navigation or modals.
     */
    public function test_secure_sandbox_tokens(): void {
        $tokens = player_iframe::sandbox_tokens();
        $list = explode(' ', $tokens);

        $this->assertContains('allow-scripts', $list);
        $this->assertNotContains('allow-popups', $list);
        $this->assertContains('allow-forms', $list);
        $this->assertContains('allow-downloads', $list);

        $this->assertNotContains('allow-same-origin', $list);
        $this->assertNotContains('allow-popups-to-escape-sandbox', $list);
        $this->assertNotContains('allow-top-navigation', $list);
        $this->assertNotContains('allow-top-navigation-by-user-activation', $list);
        $this->assertNotContains('allow-modals', $list);
    }

    /**
     * The frame permits fullscreen, the only feature it permits, to any origin: the
     * package's own is opaque, and a bare `fullscreen` would name the origin of the
     * frame's address, which Firefox and Safari then refuse.
     */
    public function test_allow_features(): void {
        $this->assertSame('fullscreen *', player_iframe::allow_features());
    }

    /**
     * Permissions-Policy denies sensors/hardware but never fullscreen (the iframe
     * grants it and iDevices use it).
     */
    public function test_permissions_policy(): void {
        $pp = player_iframe::permissions_policy();
        $this->assertStringContainsString('camera=()', $pp);
        $this->assertStringContainsString('microphone=()', $pp);
        $this->assertStringContainsString('geolocation=()', $pp);
        $this->assertStringNotContainsString('fullscreen', $pp);
    }

    /**
     * The CSP hardens object/base/framing and lets the package load its own files and
     * nothing else of this site, while keeping the inline/eval scripts eXeLearning needs.
     */
    public function test_content_security_policy(): void {
        $wwwroot = 'https://moodle.example.net/sub';
        $own = 'https://moodle.example.net/sub/mod/exelearning/content.php/';
        $csp = player_iframe::content_security_policy($wwwroot);

        // A frame without an origin can still send requests to the site that frames it: no
        // source list may name the site as a whole.
        $this->assertStringContainsString("default-src $own;", $csp);
        $this->assertStringContainsString("form-action $own;", $csp);
        $this->assertSame(1, substr_count($csp, "'self'"), 'only frame-ancestors');
        $this->assertDoesNotMatchRegularExpression(
            '~https://moodle\.example\.net(?!/sub/mod/exelearning/content\.php/)~',
            $csp
        );
        $this->assertStringContainsString("object-src 'none'", $csp);
        $this->assertStringContainsString("base-uri 'none'", $csp);
        $this->assertStringContainsString("frame-ancestors 'self'", $csp);
        // A sandbox directive keeps the document opaque even when opened outside the
        // iframe (e.g. its URL opened in a new tab), so author JS cannot run as
        // Moodle's origin. Tokens mirror the secure iframe sandbox, allow-downloads included
        // (a CSP sandbox applies to the document itself).
        $this->assertStringContainsString('; sandbox ' . player_iframe::sandbox_tokens(), $csp);
        $this->assertStringContainsString('allow-downloads', $csp);
        // The download-source-file iDevice compresses in blob: workers (fflate).
        $this->assertStringContainsString("worker-src $own blob:;", $csp);
        $this->assertStringContainsString("connect-src $own;", $csp);
        // Inline + eval'd scripts are required by the eXeLearning engine.
        $this->assertStringContainsString("'unsafe-inline'", $csp);
        $this->assertStringContainsString("'unsafe-eval'", $csp);
        // Strict (default): NO bare `https:` in ANY source list, so the grant in the URL
        // cannot be sent out via img/script/media; only explicit origins like
        // https://host (followed by //) are allowed.
        $this->assertDoesNotMatchRegularExpression('~\bhttps:(?!//)~', $csp);
        // The package frames nothing but its own files: a provider is framed by the
        // activity page, on demand, so no provider is requested while the package loads.
        $this->assertStringContainsString("frame-src $own;", $csp);
        $this->assertStringNotContainsString('youtube', $csp);
        $this->assertStringNotContainsString('vimeo', $csp);
    }

    /**
     * content_headers() emits Referrer-Policy + nosniff on every secure-mode file and adds
     * the document-level CSP + Permissions-Policy to all but a PDF. The sources of the CSP are
     * under $CFG->wwwroot (a site in a subdirectory included). The package always renders
     * secure.
     */
    public function test_content_headers(): void {
        $this->resetAfterTest();

        // Secure (default) + HTML document: all four headers.
        $headers = player_iframe::content_headers('index.html', 'https://moodle.example.net/sub');
        $this->assertArrayHasKey('Content-Security-Policy', $headers);
        $this->assertArrayHasKey('Permissions-Policy', $headers);
        $this->assertSame('no-referrer', $headers['Referrer-Policy']);
        $this->assertSame('nosniff', $headers['X-Content-Type-Options']);
        $this->assertStringContainsString(
            'connect-src https://moodle.example.net/sub/mod/exelearning/content.php/;',
            $headers['Content-Security-Policy']
        );

        // Secure + non-HTML subresource: the per-file headers still apply (the grant
        // rides in the URL of CSS/JS too). It ignores the document-level ones.
        $sub = player_iframe::content_headers('libs/base.css', 'https://moodle.example.net');
        $this->assertSame('no-referrer', $sub['Referrer-Policy']);
        $this->assertSame('nosniff', $sub['X-Content-Type-Options']);
        $this->assertArrayHasKey('Content-Security-Policy', $sub);
        $this->assertArrayHasKey('Permissions-Policy', $sub);

        // A browser runs script in more than HTML: an SVG image or an XML document opened
        // by its own URL is a document too, on the Moodle origin with the session cookie.
        foreach (['img/logo.svg', 'img/LOGO.SVG', 'data/feed.xml', 'page.xhtml', 'page.xht', 'old.htm'] as $scriptable) {
            $doc = player_iframe::content_headers($scriptable, 'https://moodle.example.net');
            $this->assertArrayHasKey('Content-Security-Policy', $doc, $scriptable);
            $this->assertStringContainsString('sandbox ', $doc['Content-Security-Policy'], $scriptable);
        }
        foreach (['html/page.html', 'content/resources/image.svg', 'content/resources/data.xml'] as $path) {
            $headers = player_iframe::content_headers($path, 'https://moodle.example.net');
            $this->assertStringContainsString("frame-ancestors 'self'", $headers['Content-Security-Policy'], $path);
        }
        foreach (['content/resources/site/index.html', 'content/resources/page.HTM'] as $path) {
            $headers = player_iframe::content_headers($path, 'https://moodle.example.net');
            $this->assertStringNotContainsString('frame-ancestors', $headers['Content-Security-Policy'], $path);
            $this->assertStringContainsString('sandbox ' . player_iframe::sandbox_tokens(), $headers['Content-Security-Policy']);
        }
        // The name does not say which files are documents: Moodle reads the content of a
        // file whose extension it does not know, and may send it as HTML.
        $unnamed = ['page', 'page.unknown', 'data/sheet.xsl', 'img/photo.png', 'libs/common.js', 'not-html.txt',
            'content/resources/clip.mp4', 'content/resources/notes'];
        foreach ($unnamed as $path) {
            $headers = player_iframe::content_headers($path, 'https://moodle.example.net');
            $this->assertArrayHasKey('Permissions-Policy', $headers, $path);
            $csp = $headers['Content-Security-Policy'];
            $this->assertStringEndsWith('; sandbox ' . player_iframe::sandbox_tokens(), $csp, $path);
            // The course page, which is opaque, may frame any of them.
            $this->assertStringNotContainsString('frame-ancestors', $csp, $path);
        }
        // A PDF is shown by the browser's own viewer and runs no script on this origin.
        foreach (['doc.pdf', 'content/resources/Manual.PDF'] as $pdf) {
            $headers = player_iframe::content_headers($pdf, 'https://moodle.example.net');
            $this->assertSame('nosniff', $headers['X-Content-Type-Options'], $pdf);
            $this->assertArrayNotHasKey('Content-Security-Policy', $headers, $pdf);
            $this->assertArrayNotHasKey('Permissions-Policy', $headers, $pdf);
        }
    }

    /**
     * The compatible CSP profile re-opens img/media to https: (documented weaker), while the
     * package iframe still renders opaque-origin (the CSP sandbox directive is unchanged).
     */
    public function test_csp_compatible_profile_allows_external_https(): void {
        $this->resetAfterTest();
        set_config('cspprofile', player_iframe::CSP_COMPATIBLE, 'mod_exelearning');
        $own = 'https://moodle.example.net/mod/exelearning/content.php/';
        $csp = player_iframe::content_security_policy('https://moodle.example.net');
        $this->assertMatchesRegularExpression('~img-src[^;]*\bhttps:(?!//)~', $csp);
        $this->assertMatchesRegularExpression('~media-src[^;]*\bhttps:(?!//)~', $csp);
        // Frames stay closed even here: an external one cannot work in the sandbox.
        $this->assertStringContainsString("frame-src $own;", $csp);
        // And what it may ask this site for is no wider than in the strict profile.
        $this->assertStringContainsString("connect-src $own;", $csp);
        $this->assertStringContainsString("form-action $own;", $csp);
        $this->assertStringContainsString('sandbox allow-scripts allow-forms allow-downloads', $csp);
        $this->assertStringContainsString("worker-src $own blob:;", $csp);
    }

    /**
     * csp_profile() defaults to strict; an unset or unrecognised value fails safe to strict.
     */
    public function test_csp_profile_defaults_strict(): void {
        $this->resetAfterTest();
        $this->assertSame(player_iframe::CSP_STRICT, player_iframe::csp_profile());
        set_config('cspprofile', 'bogus', 'mod_exelearning');
        $this->assertSame(player_iframe::CSP_STRICT, player_iframe::csp_profile());
        set_config('cspprofile', player_iframe::CSP_COMPATIBLE, 'mod_exelearning');
        $this->assertSame(player_iframe::CSP_COMPATIBLE, player_iframe::csp_profile());
    }

    /**
     * The external-embed policy defaults to strict; an unset or unrecognised value fails safe
     * to strict, and 'open' must be explicitly configured.
     */
    public function test_embed_mode_defaults_strict(): void {
        $this->resetAfterTest();
        $this->assertSame(player_iframe::EMBED_STRICT, player_iframe::embed_mode());
        set_config('embedmode', 'bogus', 'mod_exelearning');
        $this->assertSame(player_iframe::EMBED_STRICT, player_iframe::embed_mode());
        set_config('embedmode', player_iframe::EMBED_OPEN, 'mod_exelearning');
        $this->assertSame(player_iframe::EMBED_OPEN, player_iframe::embed_mode());
    }

    /**
     * The frame is named for the page, unless the visit continues an attempt in an opaque
     * frame: then its name carries what the attempt left behind, for the script in the
     * frame to start from, and nothing that identifies the attempt to the server.
     */
    public function test_frame_name_carries_a_continued_attempt(): void {
        $this->assertSame('exelearningobject', player_iframe::frame_name(null));

        $name = player_iframe::frame_name((object) [
            'attempt' => 2,
            'sessiontoken' => 'attempt-token',
            'cmi' => ['cmi.suspend_data' => '{"a":1}', 'cmi.core.lesson_status' => 'incomplete'],
            'itemscores' => ['idevice-1' => ['scorepct' => 50, 'weighted' => 5, 'title' => 'Quiz']],
        ]);

        $this->assertStringStartsWith(player_iframe::STATE_PREFIX, $name);
        $this->assertSame(
            ['resume' => [
                'cmi' => ['cmi.suspend_data' => '{"a":1}', 'cmi.core.lesson_status' => 'incomplete'],
                'itemscores' => ['idevice-1' => ['scorepct' => 50, 'weighted' => 5, 'title' => 'Quiz']],
            ]],
            json_decode(substr($name, strlen(player_iframe::STATE_PREFIX)), true)
        );
        $this->assertStringNotContainsString('attempt-token', $name);
        // The script in the frame looks for the same start.
        $this->assertStringContainsString(
            "var STATE = '" . player_iframe::STATE_PREFIX . "';",
            file_get_contents(__DIR__ . '/../js/scorm_bridge_shim.js')
        );
    }
}
