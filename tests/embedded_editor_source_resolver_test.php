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
use mod_exelearning\local\embedded_editor_source_resolver as resolver;

/**
 * Tests for the bundled-only embedded editor source resolver (DEC-106-01).
 *
 * @package    mod_exelearning
 * @category   test
 * @copyright  2026 ATE (Área de Tecnología Educativa)
 * @license    http://www.gnu.org/copyleft/gpl.html GNU GPL v3 or later
 * @covers     \mod_exelearning\local\embedded_editor_source_resolver
 */
final class embedded_editor_source_resolver_test extends advanced_testcase {
    /**
     * Point the resolver at a bundled directory for this test.
     *
     * The override lives in $CFG, so resetAfterTest() restores the real
     * dist/static path automatically.
     *
     * @param string $dir Absolute path to use as the bundled editor directory.
     * @return void
     */
    private function override_bundled_dir(string $dir): void {
        global $CFG;
        $CFG->mod_exelearning_bundled_editor_dir = $dir;
    }

    /**
     * Older builds with an index and assets but no isolated preview must be refused.
     */
    public function test_editor_requires_local_preview_and_viewer_manifest(): void {
        $base = make_temp_directory('mod_exelearning/resolver-' . uniqid());

        // A non-existent directory is invalid.
        $this->assertFalse(resolver::validate_editor_dir($base . '/nope'));

        // An index.html with no asset dir alongside it is invalid.
        $noassets = $base . '/noassets';
        make_writable_directory($noassets);
        file_put_contents($noassets . '/index.html', 'x');
        $this->assertFalse(resolver::validate_editor_dir($noassets));

        // An index and static assets alone (as in v4.0.6) are insufficient.
        make_writable_directory($noassets . '/app');
        file_put_contents($noassets . '/app/app.bundle.js', 'x');
        $this->assertFalse(resolver::validate_editor_dir($noassets));

        $valid = $base . '/valid';
        $this->getDataGenerator()->get_plugin_generator('mod_exelearning')->create_bundled_editor($valid);
        $this->assertTrue(resolver::validate_editor_dir($valid));

        // A broken unpack must fail closed even if only one file is missing.
        $files = [
            'index.html',
            'app/preview.html',
            'app/embedding/manifest.json',
            'app/common/exe_external_media/dist/exe-external-media.manifest.json',
        ];
        foreach ($files as $file) {
            $path = $valid . '/' . $file;
            rename($path, $path . '.bak');
            $this->assertFalse(resolver::validate_editor_dir($valid), $file);
            file_put_contents($path, '');
            $this->assertFalse(resolver::validate_editor_dir($valid), $file);
            rename($path . '.bak', $path);
        }

        remove_dir($base);
    }

    /**
     * A valid bundled editor is detected and exposed through every accessor.
     */
    public function test_valid_bundled_editor_is_detected(): void {
        $this->resetAfterTest();

        $dir = make_temp_directory('mod_exelearning/resolver-' . uniqid()) . '/static';
        $this->getDataGenerator()->get_plugin_generator('mod_exelearning')->create_bundled_editor($dir);
        $this->override_bundled_dir($dir);

        $this->assertTrue(resolver::is_available());
        $this->assertSame($dir, resolver::get_editor_dir());
        $this->assertSame($dir . '/index.html', resolver::get_index_source());
    }

    /**
     * An absent bundled editor disables embedded editing cleanly (null, not errors).
     */
    public function test_absent_bundled_editor_yields_no_source(): void {
        $this->resetAfterTest();

        $this->override_bundled_dir(
            make_temp_directory('mod_exelearning/resolver-' . uniqid()) . '/missing'
        );

        $this->assertFalse(resolver::is_available());
        $this->assertNull(resolver::get_editor_dir());
        $this->assertNull(resolver::get_index_source());
    }

    /**
     * An invalid bundled editor (index.html without assets) is rejected.
     */
    public function test_invalid_bundled_editor_is_rejected(): void {
        $this->resetAfterTest();

        $dir = make_temp_directory('mod_exelearning/resolver-' . uniqid()) . '/static';
        make_writable_directory($dir);
        file_put_contents($dir . '/index.html', 'x');
        $this->override_bundled_dir($dir);

        $this->assertFalse(resolver::is_available());
        $this->assertNull(resolver::get_editor_dir());
    }

    /**
     * A leftover admin-installed editor in moodledata is never considered (DEC-106-01).
     *
     * Sites upgrading from the runtime-installer era may still carry
     * moodledata/mod_exelearning/embedded_editor; it must be ignored even when the
     * bundled source is absent.
     */
    public function test_stale_moodledata_editor_is_ignored(): void {
        global $CFG;
        $this->resetAfterTest();

        // Plant a perfectly valid editor where the removed installer used to put it.
        $staledir = $CFG->dataroot . '/mod_exelearning/embedded_editor';
        $this->getDataGenerator()->get_plugin_generator('mod_exelearning')->create_bundled_editor($staledir);

        // No bundled source available.
        $this->override_bundled_dir(
            make_temp_directory('mod_exelearning/resolver-' . uniqid()) . '/missing'
        );

        $this->assertFalse(resolver::is_available());
        $this->assertNull(resolver::get_editor_dir());
        $this->assertNull(resolver::get_index_source());

        remove_dir($staledir);
    }

    /**
     * Point the resolver at a valid editor that ships the given UI locales.
     *
     * @param string[] $locales Editor locale codes to ship i18n files for.
     * @return void
     */
    private function use_editor_with_locales(array $locales): void {
        $dir = make_temp_directory('mod_exelearning/resolver-' . uniqid()) . '/static';
        $this->getDataGenerator()->get_plugin_generator('mod_exelearning')->create_bundled_editor($dir);
        make_writable_directory($dir . '/app/common/i18n');
        foreach ($locales as $locale) {
            file_put_contents($dir . '/app/common/i18n/common_i18n.' . $locale . '.js', '');
        }
        $this->override_bundled_dir($dir);
    }

    /**
     * Moodle languages map to the shipped editor locale, regional variants to
     * their base language and ca_valencia to the editor's Valencian locale.
     */
    public function test_get_editor_locale_maps_moodle_languages(): void {
        $this->resetAfterTest();
        $this->use_editor_with_locales(['ca', 'en', 'es', 'eu', 'gl', 'pt', 'va']);

        $this->assertSame('es', resolver::get_editor_locale('es'));
        $this->assertSame('eu', resolver::get_editor_locale('eu'));
        $this->assertSame('es', resolver::get_editor_locale('es_mx'));
        $this->assertSame('pt', resolver::get_editor_locale('pt_br'));
        $this->assertSame('en', resolver::get_editor_locale('en_us'));
        $this->assertSame('ca', resolver::get_editor_locale('ca'));
        $this->assertSame('va', resolver::get_editor_locale('ca_valencia'));
    }

    /**
     * Languages the bundled editor does not ship yield null so the editor keeps
     * its own default.
     */
    public function test_get_editor_locale_returns_null_for_unshipped_language(): void {
        $this->resetAfterTest();
        $this->use_editor_with_locales(['en', 'es']);

        $this->assertNull(resolver::get_editor_locale('fr'));
        $this->assertNull(resolver::get_editor_locale('zh_cn'));
        $this->assertNull(resolver::get_editor_locale('ca_valencia'));
    }

    /**
     * Codes that are not bare lowercase language codes never reach the
     * filesystem check or the editor's JavaScript.
     */
    public function test_get_editor_locale_rejects_malformed_codes(): void {
        $this->resetAfterTest();
        $this->use_editor_with_locales(['en', 'es']);

        $this->assertNull(resolver::get_editor_locale(''));
        $this->assertNull(resolver::get_editor_locale('ES'));
        $this->assertNull(resolver::get_editor_locale('../es'));
        $this->assertNull(resolver::get_editor_locale('es"</script>'));
        $this->assertNull(resolver::get_editor_locale('es/../../en'));
    }

    /**
     * Without a usable bundled editor there is no editor locale.
     */
    public function test_get_editor_locale_without_editor_is_null(): void {
        $this->resetAfterTest();
        $this->override_bundled_dir(
            make_temp_directory('mod_exelearning/resolver-' . uniqid()) . '/missing'
        );

        $this->assertNull(resolver::get_editor_locale('es'));
    }
}
