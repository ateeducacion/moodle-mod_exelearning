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

namespace mod_exelearning\local\preview;

use ExeLearningMoodle\ContentDelivery\PreviewArchive;

defined('MOODLE_INTERNAL') || die();
require_once(__DIR__ . '/../../../lib/content-delivery/PreviewArchive.php');

/**
 * Adapt preview archive checks to Moodle paths, limits and error codes.
 *
 * @package    mod_exelearning
 * @copyright  2026 ATE (Área de Tecnología Educativa)
 * @license    http://www.gnu.org/copyleft/gpl.html GNU GPL v3 or later
 */
final class zip_inspector {
    /**
     * Extract a preview ZIP into private staging storage.
     *
     * @param string $path Local ZIP path.
     * @param string $target Empty staging directory.
     * @param array $limits Entry and uncompressed byte limits.
     * @return bool|string True or a localised error key.
     */
    public static function extract(string $path, string $target, array $limits) {
        $error = PreviewArchive::extract(
            $path,
            $target,
            $limits['maxfiles'],
            $limits['maxbytes'],
            static fn(string $name): bool => serving::normalize_content_path($name) === $name
        );
        return match ($error) {
            null => true,
            'invalid_zip' => 'invalidpreviewzip',
            'too_many_entries' => 'previewtoomanyfiles',
            'too_large' => 'previewtoolarge',
            'missing_index' => 'previewmissingindex',
            'invalid_entry' => 'invalidpreviewpath',
            default => 'previewstorage',
        };
    }
}
