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
use mod_exelearning\local\content_grant;

/**
 * Tests for the grant a package frame reads its own files with.
 *
 * content.php redeems a grant with core's require_user_key_login(), which is
 * validate_user_key() plus becoming the key's user. The tests below hold the grant to
 * validate_user_key() directly, with what content.php would pass it: the key in the
 * path and the script that key is stored under ({@see content_grant::stored_script()}).
 *
 * @package    mod_exelearning
 * @category   test
 * @copyright  2026 ATE (Área de Tecnología Educativa)
 * @license    http://www.gnu.org/copyleft/gpl.html GNU GPL v3 or later
 * @covers     \mod_exelearning\local\content_grant
 */
final class content_grant_test extends advanced_testcase {
    /** The session most of these grants are made in. */
    private const SESSION = 'u3k1v0b2qj8m5c7d9f4g6h1a2s';

    /**
     * What content.php does with a request: the key, the script it is stored under, the activity.
     *
     * @param \stdClass $request
     * @return \stdClass The key row.
     */
    private function redeem(\stdClass $request): \stdClass {
        return validate_user_key($request->key, content_grant::stored_script($request), $request->cmid);
    }

    /**
     * Mints a grant and reads it back out of its URL.
     *
     * @param int $cmid
     * @param int $revision
     * @param int $userid
     * @param string $sessionid The Moodle session of the page that shows the frame.
     * @return \stdClass The parsed request for the package's first page.
     */
    private function grant(int $cmid, int $revision, int $userid, string $sessionid = self::SESSION): \stdClass {
        $path = content_grant::url($cmid, $revision, $userid, null, $sessionid)->out(false);
        $this->assertStringContainsString('/mod/exelearning/content.php/', $path);
        $request = content_grant::parse(substr($path, strpos($path, 'content.php') + strlen('content.php')));
        $this->assertNotNull($request);
        return $request;
    }

    /**
     * Asserts that core refuses the key, and for the reason given: a test that only
     * expected "an exception" would pass on any other refusal.
     *
     * @param string $errorcode The moodle_exception error code expected.
     * @param string $token
     * @param string $script
     * @param int|null $instance
     */
    private function assert_refused(string $errorcode, string $token, string $script, ?int $instance): void {
        try {
            validate_user_key($token, $script, $instance);
            $this->fail('The key was accepted.');
        } catch (\moodle_exception $e) {
            $this->assertSame($errorcode, $e->errorcode);
        }
    }

    /**
     * The URL names the activity, the revision and the first page, and its grant
     * validates for exactly that viewer.
     */
    public function test_a_grant_opens_its_own_activity_and_revision_for_its_viewer(): void {
        $this->resetAfterTest();
        $user = $this->getDataGenerator()->create_user();

        $request = $this->grant(42, 7, (int) $user->id);

        $this->assertSame(42, $request->cmid);
        $this->assertSame(7, $request->revision);
        $this->assertSame(['index.html'], $request->args);
        $this->assertEquals($user->id, $this->redeem($request)->userid);
    }

    /**
     * The grant is not the site-wide file key: tokenpluginfile.php would not take it.
     */
    public function test_a_grant_is_not_a_core_files_key(): void {
        $this->resetAfterTest();
        $user = $this->getDataGenerator()->create_user();
        $request = $this->grant(42, 7, (int) $user->id);

        $this->assert_refused('invalidkey', $request->key, 'core_files', null);
    }

    /**
     * Naming another activity in the path does not make the grant open it.
     */
    public function test_a_grant_does_not_open_another_activity(): void {
        $this->resetAfterTest();
        $user = $this->getDataGenerator()->create_user();
        $request = $this->grant(42, 7, (int) $user->id);

        $this->assert_refused('invalidkey', $request->key, content_grant::stored_script($request), 43);
    }

    /**
     * Nor another revision of the same activity.
     */
    public function test_a_grant_does_not_open_another_revision(): void {
        $this->resetAfterTest();
        $user = $this->getDataGenerator()->create_user();
        $request = $this->grant(42, 7, (int) $user->id);

        $request->revision = 8;
        $this->assertSame('', content_grant::stored_script($request));
        $this->assert_refused('invalidkey', $request->key, '', 42);
    }

    /**
     * The path names the key by its row, so that content.php finds it with two exact
     * lookups. Naming the row of a key that is not a grant opens nothing: not the
     * viewer's site-wide file key, not somebody else's grant.
     */
    public function test_only_a_grant_is_found_by_the_row_a_path_names(): void {
        global $DB;
        $this->resetAfterTest();
        $user = $this->getDataGenerator()->create_user();
        $request = $this->grant(42, 7, (int) $user->id);
        $filekey = get_user_key('core_files', $user->id);

        $forged = clone $request;
        $forged->keyid = (int) $DB->get_field('user_private_key', 'id', ['value' => $filekey], MUST_EXIST);
        $forged->key = $filekey;
        $this->assertSame('', content_grant::stored_script($forged));

        $forged->keyid = 0;
        $this->assertSame('', content_grant::stored_script($forged));

        // The right row with the wrong key is core's to refuse.
        $this->assert_refused('invalidkey', 'notthekey', content_grant::stored_script($request), 42);
    }

    /**
     * Each Moodle session of a viewer has a grant of its own, and logging out of one
     * ends that one at once: the other device, and everybody else, keep theirs.
     */
    public function test_logging_out_ends_the_grants_of_that_session_only(): void {
        $this->resetAfterTest();
        $user = $this->getDataGenerator()->create_user();
        $other = $this->getDataGenerator()->create_user();
        $here = $this->grant(42, 7, (int) $user->id, 'sessionhere');
        $alsohere = $this->grant(43, 2, (int) $user->id, 'sessionhere');
        $there = $this->grant(42, 7, (int) $user->id, 'sessionthere');
        $theirs = $this->grant(42, 7, (int) $other->id, 'sessiontheirs');
        $filekey = get_user_key('core_files', $user->id);
        $this->assertNotSame($here->key, $there->key);

        \core\event\user_loggedout::create([
            'userid' => $user->id,
            'objectid' => $user->id,
            'other' => ['sessionid' => 'sessionhere'],
        ])->trigger();

        $this->assertSame('', content_grant::stored_script($here));
        $this->assertSame('', content_grant::stored_script($alsohere));
        $this->assertEquals($user->id, $this->redeem($there)->userid);
        $this->assertEquals($other->id, $this->redeem($theirs)->userid);
        $this->assertEquals($user->id, validate_user_key($filekey, 'core_files', null)->userid);
    }

    /**
     * Neither the URL the package can read nor the row says which session it was: the
     * session id is a credential for the whole site.
     */
    public function test_the_session_is_in_neither_the_url_nor_the_row(): void {
        global $DB;
        $this->resetAfterTest();
        $user = $this->getDataGenerator()->create_user();

        $url = content_grant::url(42, 7, (int) $user->id, null, self::SESSION)->out(false);
        $request = $this->grant(42, 7, (int) $user->id);
        $row = $DB->get_record('user_private_key', ['id' => $request->keyid], '*', MUST_EXIST);
        $tag = substr($row->script, strrpos($row->script, '/') + 1);

        $this->assertStringEndsWith("/mod/exelearning/content.php/{$request->token}/42/7/index.html", $url);
        $this->assertStringNotContainsString(self::SESSION, $url);
        $this->assertStringNotContainsString($tag, $url);
        $this->assertSame("{$row->id}x{$row->value}", $request->token);
        $this->assertStringNotContainsString(self::SESSION, json_encode($row));
        $this->assertSame(32, strlen($tag));
    }

    /**
     * It lasts between one and two hours, and is the same URL for the rest of the hour
     * so that a reload finds the package in the browser's cache.
     */
    public function test_a_grant_is_short_lived_and_stable_within_the_hour(): void {
        global $DB;
        $this->resetAfterTest();
        $user = $this->getDataGenerator()->create_user();

        $first = $this->grant(42, 7, (int) $user->id);
        $second = $this->grant(42, 7, (int) $user->id);

        $this->assertSame($first->token, $second->token);
        $key = $DB->get_record('user_private_key', ['value' => $first->key], '*', MUST_EXIST);
        $this->assertGreaterThan(time() + HOURSECS - 1, (int) $key->validuntil);
        $this->assertLessThanOrEqual(time() + 2 * HOURSECS, (int) $key->validuntil);

        $DB->set_field('user_private_key', 'validuntil', time() - 1, ['id' => $key->id]);
        $this->assert_refused('expiredkey', $first->key, content_grant::stored_script($first), 42);
    }

    /**
     * A viewer whose address changes keeps the activity (a phone leaving Wi-Fi, IPv4 and
     * IPv6 in turn): the grant opens only the package the frame already shows, so it is
     * not tied to an address.
     */
    public function test_a_grant_survives_a_change_of_address(): void {
        $this->resetAfterTest();
        $user = $this->getDataGenerator()->create_user();
        $_SERVER['REMOTE_ADDR'] = '192.0.2.10';
        $request = $this->grant(42, 7, (int) $user->id);

        $_SERVER['REMOTE_ADDR'] = '2001:db8::20';
        $this->assertEquals($user->id, $this->redeem($request)->userid);
    }

    /**
     * The page that holds the frame can give its grant more time: the same URL keeps
     * working, for the same viewer, activity and revision only, and only from the
     * session the grant was made in.
     */
    public function test_a_grant_can_be_renewed_by_its_viewer_for_its_revision(): void {
        global $DB;
        $this->resetAfterTest();
        $user = $this->getDataGenerator()->create_user();
        $other = $this->getDataGenerator()->create_user();
        $request = $this->grant(42, 7, (int) $user->id);
        $DB->set_field('user_private_key', 'validuntil', time() - 1, ['value' => $request->key]);
        $script = content_grant::stored_script($request);
        $this->assert_refused('expiredkey', $request->key, $script, 42);

        $this->assertNull(content_grant::renew($request->token, 42, 7, (int) $other->id, self::SESSION));
        $this->assertNull(content_grant::renew($request->token, 43, 7, (int) $user->id, self::SESSION));
        $this->assertNull(content_grant::renew($request->token, 42, 8, (int) $user->id, self::SESSION));
        $this->assertNull(content_grant::renew($request->token, 42, 7, (int) $user->id, 'anothersession'));
        $this->assertNull(content_grant::renew("{$request->keyid}xnotthekey", 42, 7, (int) $user->id, self::SESSION));
        $this->assertNull(content_grant::renew('nosuchtoken', 42, 7, (int) $user->id, self::SESSION));
        $this->assert_refused('expiredkey', $request->key, $script, 42);

        $until = content_grant::renew($request->token, 42, 7, (int) $user->id, self::SESSION);
        $this->assertSame(content_grant::expiry(time()), $until);
        $this->assertEquals($user->id, $this->redeem($request)->userid);
    }

    /**
     * Making a grant removes the same viewer's expired ones, and nobody else's keys.
     */
    public function test_expired_grants_of_the_viewer_are_removed_when_one_is_made(): void {
        global $DB;
        $this->resetAfterTest();
        $user = $this->getDataGenerator()->create_user();
        $other = $this->getDataGenerator()->create_user();

        $old = $this->grant(42, 6, (int) $user->id);
        $theirs = $this->grant(42, 6, (int) $other->id);
        $DB->set_field('user_private_key', 'validuntil', time() - 1, ['value' => $old->key]);
        $DB->set_field('user_private_key', 'validuntil', time() - 1, ['value' => $theirs->key]);
        // An expired key of the same viewer for something else is not this class's to remove.
        $filekey = get_user_key('core_files', $user->id, null, null, time() - 1);

        $this->grant(42, 7, (int) $user->id);

        $this->assertFalse($DB->record_exists('user_private_key', ['value' => $old->key]));
        $this->assertTrue($DB->record_exists('user_private_key', ['value' => $theirs->key]));
        $this->assertTrue($DB->record_exists('user_private_key', ['value' => $filekey]));
    }

    /**
     * Only /{row}x{key}/{cmid}/{revision}/{file path} is a request; anything else is not served.
     *
     * @dataProvider not_a_request_provider
     * @param string $path
     */
    public function test_a_path_that_is_not_a_request_is_refused(string $path): void {
        $this->assertNull(content_grant::parse($path));
    }

    /**
     * Paths content.php must not serve.
     *
     * @return array<string,array{string}>
     */
    public static function not_a_request_provider(): array {
        return [
            'empty' => [''],
            'no file' => ['/5xabc123/42/7'],
            'no token' => ['//42/7/index.html'],
            'token with a separator' => ['/5xabc-123/42/7/index.html'],
            'a key and no row' => ['/abc123/42/7/index.html'],
            'a row and no key' => ['/5x/42/7/index.html'],
            'activity is not a number' => ['/5xabc123/4x/7/index.html'],
            'revision is not a number' => ['/5xabc123/42/-7/index.html'],
            'another file area' => ['/5xabc123/42/package/0/source.elpx'],
        ];
    }

    /**
     * The frame can be opened on any page of the package, and on its root: the same
     * grant, with the page after it (DEC-193-01 reopens the page a learner left).
     */
    public function test_a_grant_names_the_page_to_open(): void {
        $this->resetAfterTest();
        $user = $this->getDataGenerator()->create_user();
        $now = time();
        $first = content_grant::url(42, 7, (int) $user->id, $now, self::SESSION)->out(false);
        $page = content_grant::url(42, 7, (int) $user->id, $now, self::SESSION, 'html/segunda página.html')->out(false);
        $root = content_grant::url(42, 7, (int) $user->id, $now, self::SESSION, '')->out(false);

        $this->assertStringEndsWith('/42/7/', $root);
        $this->assertSame($root . 'index.html', $first);
        $this->assertSame($root . 'html/segunda%20p%C3%A1gina.html', $page);
        $request = content_grant::parse(rawurldecode(substr($page, strpos($page, 'content.php') + strlen('content.php'))));
        $this->assertSame(['html', 'segunda página.html'], $request->args);
        $this->assertSame((int) $user->id, (int) $this->redeem($request)->userid);
    }

    /**
     * The file path is kept as it came, folders included.
     */
    public function test_the_file_path_keeps_its_folders(): void {
        $request = content_grant::parse('/5xabc123/42/7/content/css/base.css');
        $this->assertSame(['content', 'css', 'base.css'], $request->args);
        $this->assertSame(5, $request->keyid);
        $this->assertSame('abc123', $request->key);
        $this->assertSame('5xabc123', $request->token);
    }
}
