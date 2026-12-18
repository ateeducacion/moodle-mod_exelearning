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

namespace mod_exelearning\external;

use context_module;
use core_external\external_api;
use core_external\external_function_parameters;
use core_external\external_single_structure;
use core_external\external_value;
use mod_exelearning\local\content_grant;

/**
 * External function: keep the grant of an open activity page alive.
 *
 * The package frame reads its files with a grant that runs out within two hours
 * ({@see content_grant}). The page that holds the frame calls this shortly before,
 * over its own session, so a learner who stays on one activity for longer does not
 * lose the package's files. It only ever extends a grant the caller already holds,
 * made in the session that calls, for an activity the caller may still view.
 *
 * @package    mod_exelearning
 * @copyright  2026 ATE (Área de Tecnología Educativa)
 * @license    http://www.gnu.org/copyleft/gpl.html GNU GPL v3 or later
 */
class renew_content_grant extends external_api {
    /**
     * Parameters for execute().
     *
     * @return external_function_parameters
     */
    public static function execute_parameters(): external_function_parameters {
        return new external_function_parameters([
            'cmid' => new external_value(PARAM_INT, 'Course module id of the activity the page shows'),
            'token' => new external_value(PARAM_ALPHANUM, 'The grant in the URL of the package frame'),
        ]);
    }

    /**
     * Extends the caller's grant for the published revision of an activity.
     *
     * @param int $cmid Course module id.
     * @param string $token The grant to extend.
     * @return array lifetime: seconds the grant now has left, or 0 when the page has to be loaded again.
     */
    public static function execute(int $cmid, string $token): array {
        global $DB, $USER;

        ['cmid' => $cmid, 'token' => $token] = self::validate_parameters(
            self::execute_parameters(),
            ['cmid' => $cmid, 'token' => $token]
        );
        [, $cm] = get_course_and_cm_from_cmid($cmid, 'exelearning');
        $context = context_module::instance($cm->id);
        self::validate_context($context);
        require_capability('mod/exelearning:view', $context);

        $revision = (int) $DB->get_field('exelearning', 'revision', ['id' => $cm->instance], MUST_EXIST);
        $until = content_grant::renew($token, (int) $cm->id, $revision, (int) $USER->id);
        // How long, not until when: the page's clock need not agree with this one.
        return ['lifetime' => $until === null ? 0 : max(0, $until - time())];
    }

    /**
     * Return value of execute().
     *
     * @return external_single_structure
     */
    public static function execute_returns(): external_single_structure {
        return new external_single_structure([
            'lifetime' => new external_value(PARAM_INT, 'Seconds the grant has left, or 0 when it could not be extended'),
        ]);
    }
}
