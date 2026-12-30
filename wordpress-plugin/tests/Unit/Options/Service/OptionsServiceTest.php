<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Options\Service;

use Brain\Monkey\Functions;
use Loopress\Options\Exception\ProtectedOptionException;
use Loopress\Options\Exception\ReservedOptionNameException;
use Loopress\Options\Exception\UnsupportedOptionValueException;
use Loopress\Options\Service\OptionOwnerGuesser;
use Loopress\Options\Service\OptionsService;
use Loopress\Shared\StaleRevisionException;
use Loopress\Tests\Stubs\FakeOptionsWpdb;
use Loopress\Tests\Unit\BrainMonkeyTestCase;

class OptionsServiceTest extends BrainMonkeyTestCase
{
    private OptionsService $service;
    private FakeOptionsWpdb $wpdb;

    protected function setUp(): void
    {
        parent::setUp();
        // loopress_option_readable / loopress_option_writable pass through to the computed
        // default unless a test overrides this.
        Functions\when('apply_filters')->alias(static fn (string $hook, mixed $value = null): mixed => $value);
        // getOption()'s revision hash goes through wp_json_encode(), unavailable outside a real
        // WordPress load; a plain json_encode() delegate is exactly what it does for the
        // JSON-safe values assertJsonSafe() already guarantees reach this point.
        Functions\when('wp_json_encode')->alias(static fn (mixed $value): string|false => json_encode($value));
        $this->service = new OptionsService(new OptionOwnerGuesser());
        $this->wpdb    = new FakeOptionsWpdb();
        $GLOBALS['wpdb'] = $this->wpdb;
    }

    protected function tearDown(): void
    {
        unset($GLOBALS['wpdb']);
        parent::tearDown();
    }

    // ── listOptionNames ─────────────────────────────────────────────────────

    public function test_list_option_names_excludes_transients(): void
    {
        Functions\when('get_option')->justReturn([]);
        $this->wpdb->rows = [
            'blogname'                    => 'yes',
            '_transient_something'        => 'no',
            '_site_transient_update_core' => 'no',
            'my_plugin_settings'          => 'no',
        ];

        $result = $this->service->listOptionNames();

        $this->assertSame(
            [
                ['name' => 'blogname', 'autoload' => 'yes', 'core' => true, 'guess' => null, 'confirmed' => false, 'pluginName' => null],
                ['name' => 'my_plugin_settings', 'autoload' => 'no', 'core' => false, 'guess' => null, 'confirmed' => false, 'pluginName' => null],
            ],
            $result,
        );
    }

    public function test_list_option_names_flags_a_known_wordpress_core_default(): void
    {
        Functions\when('get_option')->justReturn([]);
        $this->wpdb->rows = ['siteurl' => 'yes'];

        $result = $this->service->listOptionNames();

        $this->assertTrue($result[0]['core']);
    }

    public function test_list_option_names_guesses_a_source_from_an_active_plugin_slug(): void
    {
        Functions\when('get_option')->justReturn(['code-snippets/code-snippets.php']);
        $this->wpdb->rows = ['code_snippets_settings' => 'auto'];

        $result = $this->service->listOptionNames();

        $this->assertFalse($result[0]['core']);
        $this->assertSame('code-snippets', $result[0]['guess']);
    }

    // Regression coverage: even a straightforward slug/prefix match (RankMath's slug is
    // "seo-by-rank-math", but its options are prefixed "rank-math-options-"/"rank_math_") often
    // fails, which is exactly why this is exposed as a separate "guess" field, never merged with
    // the certain "core" flag.
    public function test_list_option_names_leaves_guess_null_when_no_active_plugin_prefix_matches(): void
    {
        Functions\when('get_option')->justReturn(['seo-by-rank-math/rank-math.php']);
        $this->wpdb->rows = ['rank-math-options-titles' => 'yes'];

        $result = $this->service->listOptionNames();

        $this->assertNull($result[0]['guess']);
    }

    public function test_list_option_names_never_guesses_for_a_confirmed_core_option(): void
    {
        // Contrived: a plugin slug that would otherwise prefix-match a real core option name.
        Functions\when('get_option')->justReturn(['site/site.php']);
        $this->wpdb->rows = ['site_icon' => 'yes'];

        $result = $this->service->listOptionNames();

        $this->assertTrue($result[0]['core']);
        $this->assertNull($result[0]['guess']);
    }

    // Regression coverage (found live): "wpforms-lite" only matches "_wpforms_transient_*" once
    // both the "-lite" marketing suffix and the option's leading underscore are accounted for.
    public function test_list_option_names_guesses_via_the_slugs_first_segment_and_a_leading_underscore(): void
    {
        Functions\when('get_option')->justReturn(['wpforms-lite/wpforms.php']);
        $this->wpdb->rows = ['_wpforms_transient_addons' => 'off'];

        $result = $this->service->listOptionNames();

        $this->assertSame('wpforms-lite', $result[0]['guess']);
    }

    // Regression coverage: a first segment shorter than MIN_GUESS_SEGMENT_LENGTH (e.g. "seo" from
    // "seo-by-rank-math") must not become a prefix candidate, it would match almost anything.
    public function test_list_option_names_does_not_use_an_overly_short_first_segment(): void
    {
        Functions\when('get_option')->justReturn(['seo-by-rank-math/rank-math.php']);
        $this->wpdb->rows = ['seo_completely_unrelated_option' => 'yes'];

        $result = $this->service->listOptionNames();

        $this->assertNull($result[0]['guess']);
    }

    public function test_list_option_names_ignores_single_file_plugins_with_no_folder_slug(): void
    {
        Functions\when('get_option')->justReturn(['hello.php']);
        $this->wpdb->rows = ['my_option' => 'yes'];

        $result = $this->service->listOptionNames();

        $this->assertNull($result[0]['guess']);
    }

    // ── getOption ────────────────────────────────────────────────────────────

    public function test_get_option_returns_null_when_the_option_does_not_exist(): void
    {
        Functions\when('get_option')->alias(fn(string $name, mixed $fallback = false): mixed => $fallback);

        $this->assertNull($this->service->getOption('missing'));
    }

    // Regression coverage: get_option()'s own default (false) is also a value the option can
    // legitimately be set to, so a naive "did I get false back" check would misreport this case
    // as "not found".
    public function test_get_option_distinguishes_a_false_value_from_a_missing_option(): void
    {
        Functions\when('get_option')->justReturn(false);
        $this->wpdb->rows = ['feature_flag' => 'yes'];

        $result = $this->service->getOption('feature_flag');

        $this->assertNotNull($result);
        $this->assertFalse($result['value']);
    }

    public function test_get_option_returns_the_value_and_autoload(): void
    {
        Functions\when('get_option')->justReturn(['titleSeparator' => '-']);
        $this->wpdb->rows = ['wpseo_titles' => 'no'];

        $result = $this->service->getOption('wpseo_titles');
        $this->assertNotNull($result);

        $this->assertSame(['titleSeparator' => '-'], $result['value']);
        $this->assertSame('no', $result['autoload']);
    }

    public function test_get_option_throws_when_the_value_is_not_json_safe(): void
    {
        Functions\when('get_option')->justReturn((object) ['not' => 'json-safe']);
        $this->wpdb->rows = ['legacy_option' => 'yes'];

        $this->expectException(UnsupportedOptionValueException::class);
        $this->service->getOption('legacy_option');
    }

    // ── getOption: read denylist (F10) ──────────────────────────────────────

    public function test_get_option_refuses_names_that_look_like_secrets(): void
    {
        Functions\when('get_option')->justReturn('super-secret-value');

        foreach (
            [
                'some_plugin_api_key', 'stripe_secret', 'mailserver_pass', 'auth_salt', 'jwt_token',
                'smtp_password', 'rest_nonce', 'aws_credentials', 'acme_private_key',
            ] as $name
        ) {
            try {
                $this->service->getOption($name);
                $this->fail("Expected getOption(\"{$name}\") to be refused");
            } catch (ProtectedOptionException) {
                $this->addToAssertionCount(1);
            }
        }
    }

    public function test_get_option_allows_a_plainly_non_sensitive_name(): void
    {
        Functions\when('get_option')->justReturn('Acme Blog');
        $this->wpdb->rows = ['blogname' => 'yes'];

        $option = $this->service->getOption('blogname');
        $this->assertNotNull($option);
        $this->assertSame('Acme Blog', $option['value']);
    }

    /** @return array<string, array{string}> */
    public static function credentialProvider(): array
    {
        return [
            'stripe live'   => ['sk_live_abcdefghij1234567890'],
            'stripe test'   => ['sk_test_abcdefghij1234567890'],
            'stripe rk'     => ['rk_live_abcdefghij1234567890'],
            'github ghp'    => ['ghp_' . str_repeat('a1', 18)],
            'github gho'    => ['gho_' . str_repeat('a1', 18)],
            'github pat'    => ['github_pat_' . str_repeat('A1_', 27) . 'A'],
            'slack'         => ['xoxb-1234567890-1234567890-abcdefghij'],
            'aws'           => ['AKIAABCDEFGHIJKLMNOP'],
            'google'        => ['AIza' . str_repeat('a1B', 11) . 'zz'],
            'sendgrid'      => ['SG.' . str_repeat('a1B', 22)],
            'anthropic'     => ['sk-ant-api03-' . str_repeat('a1B', 31) . 'AA'],
            'pem'           => ["-----BEGIN RSA PRIVATE KEY-----\n" . str_repeat('MIIE', 20) . "\n-----END RSA PRIVATE KEY-----"],
        ];
    }

    #[\PHPUnit\Framework\Attributes\DataProvider('credentialProvider')]
    public function test_get_option_refuses_a_credential_value_scalar_and_nested(string $secret): void
    {
        $this->wpdb->rows = ['my_settings' => 'yes'];

        foreach ([$secret, ['a' => ['b' => $secret]], ['a' => ['b' => (object) ['c' => $secret]]]] as $value) {
            Functions\when('get_option')->justReturn($value);
            try {
                $this->service->getOption('my_settings');
                $this->fail('Expected the credential value to be refused');
            } catch (ProtectedOptionException $e) {
                $this->assertStringNotContainsString($secret, $e->getMessage());
            }
        }
    }

    public function test_get_option_names_the_path_of_the_matching_value(): void
    {
        Functions\when('get_option')->justReturn(['a' => ['b' => 'AKIAABCDEFGHIJKLMNOP']]);
        $this->wpdb->rows = ['my_settings' => 'yes'];

        $this->expectException(ProtectedOptionException::class);
        $this->expectExceptionMessage('(aws-access-token) in its value at "a.b"');
        $this->service->getOption('my_settings');
    }

    public function test_get_option_allows_a_settings_array_without_credentials(): void
    {
        Functions\when('get_option')->justReturn(['color' => 'blue', 'note' => 'sk_ is a prefix', 'n' => 3]);
        $this->wpdb->rows = ['my_settings' => 'yes'];

        $this->assertNotNull($this->service->getOption('my_settings'));
    }

    public function test_get_option_filter_lets_a_credential_value_through(): void
    {
        Functions\when('get_option')->justReturn('sk_live_abcdefghij1234567890');
        $this->wpdb->rows = ['my_settings' => 'yes'];
        Functions\when('apply_filters')->alias(
            static fn (string $hook, mixed $value = null, mixed $name = null): mixed =>
                $hook === 'loopress_option_readable' && $name === 'my_settings' ? true : $value,
        );

        $this->assertNotNull($this->service->getOption('my_settings'));
    }

    public function test_get_option_read_denylist_is_filterable(): void
    {
        Functions\when('get_option')->justReturn('let-me-in');
        $this->wpdb->rows = ['tracked_api_key' => 'no'];
        Functions\when('apply_filters')->alias(
            static fn (string $hook, mixed $value = null, mixed $name = null): mixed =>
                $hook === 'loopress_option_readable' && $name === 'tracked_api_key' ? true : $value,
        );

        $option = $this->service->getOption('tracked_api_key');
        $this->assertNotNull($option);
        $this->assertSame('let-me-in', $option['value']);
    }

    // ── updateOption ─────────────────────────────────────────────────────────

    public function test_update_option_throws_for_a_reserved_name(): void
    {
        $this->expectException(ReservedOptionNameException::class);
        $this->service->updateOption('active_plugins', ['x'], null);
    }

    public function test_update_and_delete_refuse_behaviour_changing_core_and_loopress_options(): void
    {
        $names = [
            'default_role', 'users_can_register', 'siteurl', 'home', 'cron', 'uninstall_plugins',
            'mailserver_pass', 'db_version', 'loopress_disabled_features',
        ];

        foreach ($names as $name) {
            foreach (['update', 'delete'] as $op) {
                try {
                    $op === 'update'
                        ? $this->service->updateOption($name, 'x', null)
                        : $this->service->deleteOption($name);
                    $this->fail("Expected {$op} of \"{$name}\" to be refused");
                } catch (ProtectedOptionException) {
                    $this->addToAssertionCount(1);
                }
            }
        }
    }

    public function test_update_refuses_the_role_map_and_is_not_bypassed_by_surrounding_whitespace(): void
    {
        // WordPress trims the option name before writing, so a denied name padded with spaces
        // must still be refused, not silently written to its trimmed (protected) form.
        foreach (['wp_user_roles', 'wp_user_roles ', ' default_role', "home\t"] as $name) {
            try {
                $this->service->updateOption($name, 'x', null);
                $this->fail("Expected update of \"{$name}\" to be refused");
            } catch (ProtectedOptionException) {
                $this->addToAssertionCount(1);
            }
        }
    }

    public function test_update_option_write_denylist_is_filterable(): void
    {
        Functions\when('update_option')->justReturn(true);
        Functions\when('get_option')->justReturn('member');
        $this->wpdb->rows = ['default_role' => 'yes'];
        Functions\when('apply_filters')->alias(
            static fn (string $hook, mixed $value = null, mixed $name = null): mixed =>
                $hook === 'loopress_option_writable' && $name === 'default_role' ? true : $value,
        );

        $result = $this->service->updateOption('default_role', 'member', null);
        $this->assertSame('member', $result['value']);
    }

    // A source site's id can be a page on the target: WordPress would print it as CSS, then
    // overwrite it on the next save of Additional CSS. A copied -1 stops the site's CSS loading.
    #[\PHPUnit\Framework\Attributes\DataProvider('customCssPostIds')]
    public function test_update_option_keeps_the_sites_own_additional_css_post_id(int $pushed): void
    {
        $stored = $this->fakeStoredOption(['custom_css_post_id' => 12, 'color' => 'red']);

        $result = $this->service->updateOption('theme_mods_astra', ['custom_css_post_id' => $pushed, 'color' => 'blue'], null);

        $this->assertSame(['color' => 'blue', 'custom_css_post_id' => 12], $stored->value);
        $this->assertSame(['color' => 'blue'], $result['value']);
    }

    /** @return array<string, array{int}> */
    public static function customCssPostIds(): array
    {
        return ['another site\'s post' => [47], 'no Additional CSS there' => [-1]];
    }

    public function test_update_option_does_not_create_an_additional_css_post_id(): void
    {
        $stored = $this->fakeStoredOption(false);

        $this->service->updateOption('theme_mods_astra', ['custom_css_post_id' => 47, 'color' => 'blue'], null);

        $this->assertSame(['color' => 'blue'], $stored->value);
    }

    public function test_the_revision_ignores_the_additional_css_post_id(): void
    {
        $this->fakeStoredOption(['color' => 'red']);
        $without = $this->service->getOption('theme_mods_astra');

        $this->fakeStoredOption(['color' => 'red', 'custom_css_post_id' => -1]);

        $this->assertSame($without, $this->service->getOption('theme_mods_astra'));
    }

    public function test_another_option_keeps_a_key_of_the_same_name(): void
    {
        $stored = $this->fakeStoredOption(['custom_css_post_id' => 12]);

        $result = $this->service->updateOption('my_plugin_settings', ['custom_css_post_id' => 47], null);

        $this->assertSame(['custom_css_post_id' => 47], $stored->value);
        $this->assertSame(['custom_css_post_id' => 47], $result['value']);
    }

    /** @return object{value: mixed} what the single option holds, false when it does not exist */
    private function fakeStoredOption(mixed $initial): object
    {
        $stored = (object) ['value' => $initial];
        Functions\when('get_option')->alias(
            static fn (string $name, mixed $fallback = false): mixed => $stored->value === false ? $fallback : $stored->value,
        );
        Functions\when('update_option')->alias(static function (string $name, mixed $value) use ($stored): bool {
            $stored->value = $value;

            return true;
        });

        return $stored;
    }

    public function test_update_option_stores_and_returns_the_new_value(): void
    {
        Functions\when('update_option')->justReturn(true);
        Functions\when('get_option')->justReturn(['a' => 1]);
        $this->wpdb->rows = ['my_option' => 'yes'];

        $result = $this->service->updateOption('my_option', ['a' => 1], null);

        $this->assertSame(['a' => 1], $result['value']);
    }

    // Regression coverage: update_option() returns false both on failure and when the new value
    // equals the old one (a no-op). Re-reading afterwards, rather than trusting that return
    // value, is what keeps a same-value push from being reported as a failure.
    public function test_update_option_does_not_treat_a_no_op_write_as_a_failure(): void
    {
        Functions\when('update_option')->justReturn(false);
        Functions\when('get_option')->justReturn(['a' => 1]);
        $this->wpdb->rows = ['my_option' => 'yes'];

        $result = $this->service->updateOption('my_option', ['a' => 1], null);

        $this->assertSame(['a' => 1], $result['value']);
    }

    // Regression coverage (found against a real WordPress 6.6+ site, which reports 'off' rather
    // than the legacy 'no'): a tracked option pulled with autoload "off" must still turn autoload
    // off on push, not silently flip it back on because only the old spelling was recognized.
    public function test_update_option_turns_autoload_off_for_both_no_and_off(): void
    {
        Functions\when('get_option')->justReturn(['a' => 1]);
        $this->wpdb->rows = ['my_option' => 'off'];

        foreach (['no', 'off'] as $autoload) {
            $captured = null;
            Functions\when('update_option')->alias(function (string $name, mixed $value, mixed $sentAutoload) use (&$captured): bool {
                $captured = $sentAutoload;
                return true;
            });

            $this->service->updateOption('my_option', ['a' => 1], $autoload);

            $this->assertFalse($captured, "autoload \"{$autoload}\" should turn autoload off");
        }
    }

    public function test_update_option_turns_autoload_on_for_yes_and_on(): void
    {
        Functions\when('get_option')->justReturn(['a' => 1]);
        $this->wpdb->rows = ['my_option' => 'on'];

        foreach (['yes', 'on'] as $autoload) {
            $captured = null;
            Functions\when('update_option')->alias(function (string $name, mixed $value, mixed $sentAutoload) use (&$captured): bool {
                $captured = $sentAutoload;
                return true;
            });

            $this->service->updateOption('my_option', ['a' => 1], $autoload);

            $this->assertTrue($captured, "autoload \"{$autoload}\" should turn autoload on");
        }
    }

    public function test_update_option_leaves_autoload_to_wordpress_for_the_auto_spellings(): void
    {
        Functions\when('get_option')->justReturn(['a' => 1]);
        $this->wpdb->rows = ['my_option' => 'auto-off'];

        foreach (['auto', 'auto-on', 'auto-off'] as $autoload) {
            $captured = 'unset';
            Functions\when('update_option')->alias(function (string $name, mixed $value, mixed $sentAutoload) use (&$captured): bool {
                $captured = $sentAutoload;
                return true;
            });

            $this->service->updateOption('my_option', ['a' => 1], $autoload);

            $this->assertNull($captured, "autoload \"{$autoload}\" should be left to WordPress");
        }
    }

    public function test_update_option_refuses_an_unknown_autoload(): void
    {
        Functions\when('get_option')->justReturn(['a' => 1]);
        Functions\expect('update_option')->never();

        $this->expectException(\Loopress\Options\Exception\UnsupportedOptionValueException::class);
        $this->service->updateOption('my_option', ['a' => 1], 'sometimes');
    }

    // ── revision / conditional writes (#234) ────────────────────────────────

    public function test_get_option_revision_is_stable_for_the_same_value(): void
    {
        Functions\when('get_option')->justReturn(['a' => 1]);
        $this->wpdb->rows = ['my_option' => 'yes'];

        $first  = $this->service->getOption('my_option');
        $this->assertNotNull($first);
        $second = $this->service->getOption('my_option');
        $this->assertNotNull($second);

        $this->assertSame($first['revision'], $second['revision']);
    }

    public function test_get_option_revision_differs_for_a_different_value(): void
    {
        $this->wpdb->rows = ['my_option' => 'yes'];

        Functions\when('get_option')->justReturn(['a' => 1]);
        $before = $this->service->getOption('my_option');
        $this->assertNotNull($before);

        Functions\when('get_option')->justReturn(['a' => 2]);
        $after = $this->service->getOption('my_option');
        $this->assertNotNull($after);

        $this->assertNotSame($before['revision'], $after['revision']);
    }

    // Regression coverage (#234): updateOption() writes value and autoload together, so a
    // revision covering only the value would let a later push, still holding the revision from
    // before an autoload-only change elsewhere, silently overwrite that change once the value
    // also changes: the precondition must see autoload-only drift too, not just value drift.
    public function test_get_option_revision_differs_for_an_autoload_only_change(): void
    {
        Functions\when('get_option')->justReturn(['a' => 1]);

        $this->wpdb->rows = ['my_option' => 'yes'];
        $before = $this->service->getOption('my_option');
        $this->assertNotNull($before);

        $this->wpdb->rows = ['my_option' => 'no'];
        $after = $this->service->getOption('my_option');
        $this->assertNotNull($after);

        $this->assertSame($before['value'], $after['value']);
        $this->assertNotSame($before['autoload'], $after['autoload']);
        $this->assertNotSame($before['revision'], $after['revision']);
    }

    public function test_update_option_succeeds_when_the_expected_revision_still_matches(): void
    {
        Functions\when('update_option')->justReturn(true);
        Functions\when('get_option')->justReturn('current value');
        $this->wpdb->rows = ['my_option' => 'yes'];
        $current = $this->service->getOption('my_option');
        $this->assertNotNull($current);
        $currentRevision = $current['revision'];

        $result = $this->service->updateOption('my_option', 'new value', null, $currentRevision);

        $this->assertSame('current value', $result['value']);
    }

    // Regression coverage (#234): the whole point of the precondition is that a write is refused,
    // not silently applied, once the option no longer holds the value the caller last read.
    public function test_update_option_throws_stale_revision_exception_when_the_value_changed_underneath(): void
    {
        Functions\when('get_option')->justReturn('someone else already changed this');
        $this->wpdb->rows = ['my_option' => 'yes'];

        $this->expectException(StaleRevisionException::class);
        $this->service->updateOption('my_option', 'new value', null, 'a-revision-that-no-longer-matches');
    }

    // Regression coverage: the message reaches a REST JSON body then the CLI's stderr, never
    // HTML, so it must not have been run through esc_html() (which would turn its quotes into
    // literal "&quot;" in the terminal).
    public function test_stale_revision_exception_message_is_not_html_escaped(): void
    {
        Functions\when('get_option')->justReturn('someone else already changed this');
        $this->wpdb->rows = ['my_option' => 'yes'];

        try {
            $this->service->updateOption('my_option', 'new value', null, 'a-revision-that-no-longer-matches');
            $this->fail('Expected a StaleRevisionException.');
        } catch (StaleRevisionException $e) {
            $this->assertStringContainsString('"my_option"', $e->getMessage());
            $this->assertStringNotContainsString('&quot;', $e->getMessage());
        }
    }

    public function test_update_option_does_not_call_update_option_when_the_revision_is_stale(): void
    {
        Functions\when('get_option')->justReturn('someone else already changed this');
        $this->wpdb->rows = ['my_option' => 'yes'];
        Functions\expect('update_option')->never();

        try {
            $this->service->updateOption('my_option', 'new value', null, 'a-revision-that-no-longer-matches');
        } catch (StaleRevisionException) {
            $this->addToAssertionCount(1);
        }
    }

    // An option that no longer exists at all is exactly as much "not the value the caller
    // expected" as one holding a different value: a precondition must still refuse the write
    // rather than treat "vanished" as an exemption from the check.
    public function test_update_option_throws_stale_revision_exception_when_the_option_no_longer_exists(): void
    {
        Functions\when('get_option')->alias(fn(string $name, mixed $fallback = false): mixed => $fallback);
        $this->wpdb->rows = [];

        $this->expectException(StaleRevisionException::class);
        $this->service->updateOption('my_option', 'new value', null, 'a-revision-from-when-it-existed');
    }

    public function test_update_option_skips_the_revision_check_entirely_when_none_is_given(): void
    {
        Functions\when('update_option')->justReturn(true);
        Functions\when('get_option')->justReturn('whatever is there now');
        $this->wpdb->rows = ['my_option' => 'yes'];

        $result = $this->service->updateOption('my_option', 'new value', null);

        $this->assertSame('whatever is there now', $result['value']);
    }

    // ── deleteOption ─────────────────────────────────────────────────────────

    public function test_delete_option_throws_for_a_reserved_name(): void
    {
        $this->expectException(ReservedOptionNameException::class);
        $this->service->deleteOption('template');
    }

    public function test_delete_option_deletes_a_non_reserved_option(): void
    {
        Functions\expect('delete_option')->once()->with('my_option')->andReturn(true);

        $this->service->deleteOption('my_option');
        $this->addToAssertionCount(1);
    }

    // ── what the caller reads ────────────────────────────────────────────────

    public function test_list_option_names_keeps_a_name_that_only_looks_like_a_transient(): void
    {
        Functions\when('get_option')->justReturn([]);
        $this->wpdb->rows = [
            'z_last'                 => 'yes',
            'my_transient_settings'  => 'yes',
            'xtransient_count'       => 'yes',
            '_transient_timeout_job' => 'no',
        ];

        $this->assertSame(
            ['my_transient_settings', 'xtransient_count', 'z_last'],
            array_column($this->service->listOptionNames(), 'name'),
        );
    }

    public function test_get_option_reads_the_trimmed_name_wordpress_would_read(): void
    {
        Functions\when('get_option')->alias(static fn(string $name, mixed $fallback = false): mixed => ['blogname' => 'Acme'][$name] ?? $fallback);
        $this->wpdb->rows = ['blogname' => 'yes'];

        $option = $this->service->getOption(' blogname ');

        $this->assertNotNull($option);
        $this->assertSame(['name' => 'blogname', 'value' => 'Acme', 'autoload' => 'yes'], array_diff_key($option, ['revision' => true]));
    }

    public function test_a_padded_name_cannot_delete_a_protected_option(): void
    {
        /** @var \ArrayObject<int, string> $deleted */
        $deleted = new \ArrayObject();
        Functions\when('delete_option')->alias(static function (string $name) use ($deleted): bool {
            $deleted->append($name);
            return true;
        });

        foreach (['wp_user_roles ', ' siteurl'] as $name) {
            try {
                $this->service->deleteOption($name);
                $this->fail("Expected delete of \"{$name}\" to be refused");
            } catch (ProtectedOptionException) {
                $this->assertCount(0, $deleted);
            }
        }

        $this->service->deleteOption(' my_option ');
        $this->assertSame(['my_option'], $deleted->getArrayCopy());
    }

    /** @return array<string, array{callable(OptionsService): mixed, string}> */
    public static function refusalProvider(): array
    {
        return [
            'secret name' => [
                static fn(OptionsService $service): mixed => $service->getOption('stripe_secret'),
                '"stripe_secret" looks like a stored secret and is not readable through the option resource. '
                . 'Allow it explicitly with the loopress_option_readable filter if that is wrong.',
            ],
            'credential value' => [
                static fn(OptionsService $service): mixed => $service->getOption('my_settings'),
                '"my_settings" holds what looks like a credential (aws-access-token) in its value and is not readable through the option resource. '
                . 'Allow it explicitly with the loopress_option_readable filter if that is wrong.',
            ],
            'protected write' => [
                static fn(OptionsService $service): mixed => $service->updateOption('siteurl', 'x', null),
                '"siteurl" is a protected option and cannot be written through the option resource. '
                . 'Allow it explicitly with the loopress_option_writable filter if you need to.',
            ],
        ];
    }

    /** @param callable(OptionsService): mixed $call */
    #[\PHPUnit\Framework\Attributes\DataProvider('refusalProvider')]
    public function test_a_refusal_says_why_and_which_filter_allows_it(callable $call, string $message): void
    {
        Functions\when('get_option')->justReturn('AKIAABCDEFGHIJKLMNOP');
        $this->wpdb->rows = ['my_settings' => 'yes'];

        try {
            $call($this->service);
            $this->fail('Expected a refusal');
        } catch (ProtectedOptionException $e) {
            $this->assertSame($message, html_entity_decode($e->getMessage(), ENT_QUOTES));
        }
    }

    public function test_a_stale_revision_says_what_the_option_holds_now(): void
    {
        Functions\when('get_option')->justReturn('changed');
        $this->wpdb->rows = ['my_option' => 'yes'];
        $current = $this->service->getOption('my_option');
        $this->assertNotNull($current);

        $this->assertSame(
            "\"my_option\" changed on WordPress since it was last read (expected revision \"old\", but its revision is now \"{$current['revision']}\"). Re-read the option and try again.",
            $this->staleMessage(),
        );

        Functions\when('get_option')->alias(static fn(string $name, mixed $fallback = false): mixed => $fallback);
        $this->assertSame(
            '"my_option" changed on WordPress since it was last read (expected revision "old", but it no longer exists). Re-read the option and try again.',
            $this->staleMessage(),
        );
    }

    public function test_an_object_nested_in_an_array_is_refused_too(): void
    {
        Functions\when('get_option')->justReturn(['ok' => 1, 'deep' => ['x' => new \stdClass()]]);
        $this->wpdb->rows = ['legacy_option' => 'yes'];

        $this->expectException(UnsupportedOptionValueException::class);
        $this->service->getOption('legacy_option');
    }

    // The search stops at 32 levels, so a self-referencing object cannot loop.
    public function test_a_credential_is_found_down_to_the_depth_cap(): void
    {
        $nest = static function (int $levels): mixed {
            $value = 'AKIAABCDEFGHIJKLMNOP';
            for ($i = 0; $i < $levels; ++$i) {
                $value = ['n' => $value];
            }
            return $value;
        };
        $this->wpdb->rows = ['my_settings' => 'yes'];

        Functions\when('get_option')->justReturn($nest(33));
        $this->assertNotNull($this->service->getOption('my_settings'));

        Functions\when('get_option')->justReturn($nest(32));
        $this->expectException(ProtectedOptionException::class);
        $this->service->getOption('my_settings');
    }

    private function staleMessage(): string
    {
        try {
            $this->service->updateOption('my_option', 'mine', null, 'old');
        } catch (StaleRevisionException $e) {
            return $e->getMessage();
        }

        $this->fail('Expected a StaleRevisionException.');
    }

    // ── credential field names ──────────────────────────────────────────────

    /** @return array<string, array{string, array<mixed>, string}> */
    public static function credentialFieldProvider(): array
    {
        return [
            'stripe webhook only' => ['woocommerce_stripe_settings', ['webhook_secret' => 'invented-1'], 'webhook_secret'],
            'paypal password'     => ['woocommerce_paypal_settings', ['api_password' => 'invented-2'], 'api_password'],
            'paypal signature'    => ['woocommerce_paypal_settings', ['sandbox_api_signature' => 'invented-3'], 'sandbox_api_signature'],
            'paypal payments'     => ['woocommerce-ppcp-data-common', ['client_secret' => 'invented-4'], 'client_secret'],
            'nested, prefixed'    => ['my_settings', ['a' => [['test_webhook_secret' => 'invented-5']]], 'a.0.test_webhook_secret'],
            'in an object'        => ['my_settings', ['a' => (object) ['private_key' => 'invented-6']], 'a.private_key'],
            'hyphenated'          => ['wpforms_settings', ['stripe-live-secret-key' => 'invented-7'], 'stripe-live-secret-key'],
            'mode suffix'         => ['my_settings', ['client_secret_sandbox' => 'invented-8'], 'client_secret_sandbox'],
        ];
    }

    /** @param array<mixed> $value */
    #[\PHPUnit\Framework\Attributes\DataProvider('credentialFieldProvider')]
    public function test_get_option_refuses_a_filled_credential_field(string $name, array $value, string $path): void
    {
        $this->wpdb->rows = [$name => 'yes'];
        Functions\when('get_option')->justReturn($value);

        try {
            $this->service->getOption($name);
            $this->fail('Expected the credential field to be refused');
        } catch (ProtectedOptionException $e) {
            $this->assertStringContainsString($path, $e->getMessage());
            $this->assertStringNotContainsString('invented-', $e->getMessage());
        }
    }

    public function test_get_option_accepts_empty_credential_fields_and_harmless_names(): void
    {
        $value = ['webhook_secret' => '', 'password_reset_subject' => 'Reset', 'token_lifetime' => '3600', 'secret_key_label' => 'Key'];
        $this->wpdb->rows = ['my_settings' => 'yes'];
        Functions\when('get_option')->justReturn($value);

        $this->assertSame($value, $this->service->getOption('my_settings')['value'] ?? null);
    }

    public function test_the_readable_filter_allows_a_credential_field(): void
    {
        $this->wpdb->rows = ['my_settings' => 'yes'];
        Functions\when('get_option')->justReturn(['client_secret' => 'invented']);
        Functions\when('apply_filters')->justReturn(true);

        $this->assertNotNull($this->service->getOption('my_settings'));
    }

    public function test_update_option_refuses_a_credential_before_writing_it(): void
    {
        Functions\expect('update_option')->never();

        $this->expectException(ProtectedOptionException::class);
        $this->service->updateOption('my_settings', ['api_password' => 'invented'], null);
    }
}
