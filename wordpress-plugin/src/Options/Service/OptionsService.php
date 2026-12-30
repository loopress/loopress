<?php

declare(strict_types=1);

namespace Loopress\Options\Service;

use Loopress\Options\Exception\OptionWriteException;
use Loopress\Options\Exception\ProtectedOptionException;
use Loopress\Options\Exception\ReservedOptionNameException;
use Loopress\Options\Exception\UnsupportedOptionValueException;
use Loopress\Shared\CredentialPatterns;
use Loopress\Shared\Revision;
use Loopress\Shared\StaleRevisionException;

// Direct, agnostic access to the wp_options table: no adapter, no per-plugin knowledge. Every
// option name is fair game except the reserved list below, already owned by another Loopress resource, the
// safety denylists (see assertReadable()/assertWritable()), and anything a site rules out via
// the loopress_option_readable / loopress_option_writable filters.
class OptionsService
{
    // Already synced by the `plugin`/`theme` resources; see the exception's own docblock.
    private const array RESERVED_NAMES = ['active_plugins', 'stylesheet', 'template'];

    // Core options whose value changes how the site behaves: a generic option-write primitive
    // must not be an escalation path. `default_role` + `users_can_register` turn every
    // public sign-up into an admin; `siteurl`/`home` hijack asset loading and redirects; `cron`
    // reschedules tasks; `uninstall_plugins` runs code on delete; `mailserver_*` is the POP3
    // fetch account; `db_version` downgrades trigger a migration. A site that genuinely needs
    // to manage one of these through Loopress can re-allow it via the loopress_option_writable
    // filter.
    private const array DENY_WRITE_NAMES = [
        'default_role', 'users_can_register', 'siteurl', 'home', 'cron', 'uninstall_plugins',
        'mailserver_url', 'mailserver_login', 'mailserver_pass', 'mailserver_port',
        'db_version', 'initial_db_version',
    ];

    // Best-effort denylist for reads: a name matching one of these looks like a stored secret,
    // and the option resource is not meant to be "GET every credential in wp_options".
    // Deliberately not exhaustive (a denylist of secret names always leaks: `stripe_sk`,
    // `mailgun_apikey`, ...); the real control for a specific site is the
    // loopress_option_readable filter, or tracking only the options it needs.
    private const array DENY_READ_PATTERNS = [
        '/secret/i', '/password/i', '/_pass$/i', '/passwd/i', '/token/i', '/_key$/i',
        '/_api_key$/i', '/apikey$/i', '/^auth_/i', '/nonce/i', '/salt/i', '/private_key/i',
        '/credential/i',
    ];

    // Field names, at any depth of a value, that hold a credential with no recognizable format (a
    // PayPal password, a webhook secret). A short exact list, unlike DENY_READ_PATTERNS: `password`
    // or `token` alone would refuse harmless settings. A prefix (`test_`, `stripe-`) and a mode
    // suffix (`_sandbox`) count too.
    private const string CREDENTIAL_FIELD = '/(?:^|[_-])(?:client[_-]secret|webhook[_-]secret|secret[_-]key|private[_-]key|api[_-]password|api[_-]signature)(?:[_-](?:test|sandbox|live|production))?$/i';

    // The id of the Additional CSS post, held in theme_mods_<theme>. An id only means something on
    // its own site: elsewhere it can be a page, which WordPress would print as CSS and overwrite
    // on the next save of Additional CSS.
    private const string SITE_ONLY_THEME_MOD = 'custom_css_post_id';

    /** @psalm-api built by the DI container */
    public function __construct(private readonly OptionOwnerGuesser $ownerGuesser)
    {
    }

    /** @return array<int, array{name: string, autoload: string, core: bool, guess: string|null, confirmed: bool, pluginName: string|null}> */
    public function listOptionNames(): array
    {
        /** @var \wpdb $wpdb */
        global $wpdb;

        /** @var list<array<mixed>>|null $rows ARRAY_A rows, which Psalm's stub doesn't type */
        $rows = $wpdb->get_results(
            $wpdb->prepare(
                "SELECT option_name, autoload FROM {$wpdb->options} " .
                    'WHERE option_name NOT LIKE %s AND option_name NOT LIKE %s ORDER BY option_name',
                $wpdb->esc_like('_transient_') . '%',
                $wpdb->esc_like('_site_transient_') . '%',
            ),
            ARRAY_A,
        );
        // get_results() returns null when the database connection isn't ready: list nothing
        // rather than fatal in the guesser's array_map().
        $rows ??= [];

        return $this->ownerGuesser->annotate($rows);
    }

    /** @return array{name: string, value: mixed, autoload: string, revision: string}|null */
    public function getOption(string $name): ?array
    {
        // WordPress get_option()/update_option()/delete_option() all trim the name before
        // touching the DB, so a trailing/leading space would otherwise let a name slip past the
        // denylist here and still resolve to the protected option on write (e.g. "wp_user_roles ").
        $name = trim($name);
        $this->assertReadable($name);

        // A unique object, never a value any option could genuinely hold, so it unambiguously
        // marks "not found": get_option()'s own default (false) is also a value the option can
        // legitimately be set to, and could not tell the two cases apart.
        $sentinel = new \stdClass();
        $value    = get_option($name, $sentinel);
        if ($value === $sentinel) {
            return null;
        }

        $value = $this->withoutSiteOnlyThemeMod($name, $value);
        $this->assertValueReadable($name, $value);
        $this->assertJsonSafe($name, $value);

        /** @var \wpdb $wpdb */

        global $wpdb;
        $rawAutoload = $wpdb->get_var($wpdb->prepare("SELECT autoload FROM {$wpdb->options} WHERE option_name = %s", $name));
        $autoload    = $rawAutoload === null ? 'yes' : (string) $rawAutoload;

        return [
            'name'     => $name,
            'value'    => $value,
            'autoload' => $autoload,
            // A content hash of everything a write actually changes (both value and autoload,
            // see updateOption()), opaque to callers, only ever compared for equality (see
            // updateOption()'s $expectedRevision). Cheap and self-contained: unlike a per-option
            // "last modified" timestamp, it needs no new storage and can be recomputed
            // identically from any read of the same state, on either side of the wire.
            'revision' => $this->revisionOf($value, $autoload),
        ];
    }

    /**
     * @param string|null $expectedRevision When given, the write is refused unless it
     *        still matches the option's current revision, i.e. nothing else changed it since the
     *        caller last read it via getOption(). This is optimistic concurrency control (a
     *        check immediately followed by the write, both within this one request), not a
     *        database-level atomic compare-and-swap: it closes the far larger window between an
     *        MCP tool's preview and its confirmed call down to this single request's own
     *        execution time, not to mathematically zero.
     * @return array{name: string, value: mixed, autoload: string, revision: string}
     */
    public function updateOption(string $name, mixed $value, ?string $autoload, ?string $expectedRevision = null): array
    {
        // Normalize before the denylist: WordPress update_option() trims the name, so an
        // untrimmed one would be checked here yet written as its trimmed form (denylist bypass).
        $name = trim($name);
        $this->assertNotReserved($name);
        $this->assertWritable($name);

        if ($expectedRevision !== null) {
            $this->assertRevisionMatches($name, $expectedRevision);
        }

        // Before the write: getOption() below would refuse this value once it is already stored.
        $this->assertValueReadable($name, $value);

        // update_option() returns false both on a genuine failure and when the new value equals
        // the old one (a no-op, not an error): re-reading afterwards is the only way to report
        // the actual resulting state either way, rather than treating that false as failure.
        // 'no'/'off' turn autoload off; WordPress itself reports either spelling depending on
        // version (confirmed live: a WordPress 6.6+ site reports 'on'/'off', not 'yes'/'no'),
        // and this service round-trips whatever it read, so both must be recognized on write or
        // an option pulled as "off" would silently flip back to autoloaded on the next push.
        update_option($name, $this->keepSiteOnlyThemeMod($name, $value), $this->autoloadFlag($autoload));

        $result = $this->getOption($name);
        if ($result === null) {
            throw new OptionWriteException(esc_html("Failed to write option \"{$name}\"."));
        }

        return $result;
    }

    // Option names are matched case-insensitively by MySQL, so is the prefix here.
    private function withoutSiteOnlyThemeMod(string $name, mixed $value): mixed
    {
        if (is_array($value) && stripos($name, 'theme_mods_') === 0) {
            unset($value[self::SITE_ONLY_THEME_MOD]);
        }

        return $value;
    }

    // What is written: the pushed value, with this site's own id or none.
    private function keepSiteOnlyThemeMod(string $name, mixed $value): mixed
    {
        $value = $this->withoutSiteOnlyThemeMod($name, $value);
        if (!is_array($value) || stripos($name, 'theme_mods_') !== 0) {
            return $value;
        }

        $current = get_option($name);
        if (is_array($current) && array_key_exists(self::SITE_ONLY_THEME_MOD, $current)) {
            $value[self::SITE_ONLY_THEME_MOD] = $current[self::SITE_ONLY_THEME_MOD];
        }

        return $value;
    }

    // 'auto', 'auto-on' and 'auto-off' are what WordPress itself reports when it chose the
    // autoload (a large value it does not autoload): null leaves that decision to WordPress, so
    // writing such an option never flips it to autoloaded on every request.
    private function autoloadFlag(?string $autoload): ?bool
    {
        if ($autoload === null || in_array($autoload, ['auto', 'auto-on', 'auto-off'], true)) {
            return null;
        }
        if (in_array($autoload, ['no', 'off'], true)) {
            return false;
        }
        if (in_array($autoload, ['yes', 'on'], true)) {
            return true;
        }

        throw new UnsupportedOptionValueException(esc_html(
            "Unknown autoload \"{$autoload}\", expected yes, no, on, off, auto, auto-on or auto-off.",
        ));
    }

    // Covers both fields a write actually changes (see updateOption()): a revision read before
    // an autoload-only change would otherwise still match after it, letting a later push with a
    // stale autoload silently overwrite that intervening change once the value changes too.
    private function revisionOf(mixed $value, string $autoload): string
    {
        // assertJsonSafe() already guarantees the value round-trips through JSON losslessly.
        return Revision::of(['autoload' => $autoload, 'value' => $value]);
    }

    private function assertRevisionMatches(string $name, string $expectedRevision): void
    {
        $current         = $this->getOption($name);
        $currentRevision = $current === null ? null : $current['revision'];

        if (!Revision::matches($currentRevision, $expectedRevision)) {
            $found = $currentRevision === null ? 'it no longer exists' : "its revision is now \"{$currentRevision}\"";
            // phpcs:disable WordPress.Security.EscapeOutput.ExceptionNotEscaped -- JSON for the CLI, never HTML: esc_html() would print &quot; (see phpcs.xml.dist).
            throw new StaleRevisionException(
                "\"{$name}\" changed on WordPress since it was last read (expected revision \"{$expectedRevision}\", but {$found}). " .
                    'Re-read the option and try again.',
            );
            // phpcs:enable WordPress.Security.EscapeOutput.ExceptionNotEscaped
        }
    }

    public function deleteOption(string $name): void
    {
        // Normalize before the denylist, same reason as updateOption(): delete_option() trims.
        $name = trim($name);
        $this->assertNotReserved($name);
        $this->assertWritable($name);

        delete_option($name);
    }

    private function assertNotReserved(string $name): void
    {
        if (in_array($name, self::RESERVED_NAMES, true)) {
            throw new ReservedOptionNameException(esc_html(
                "\"{$name}\" is managed by another Loopress resource (plugin/theme), not by option.",
            ));
        }
    }

    // Refuses to hand back a value whose name looks like a stored secret. A site that
    // genuinely tracks an option with such a name can re-allow that one name through the
    // filter (`add_filter('loopress_option_readable', fn($ok, $name) => $name === 'my_key' ?
    // true : $ok, 10, 2)`).
    private function assertReadable(string $name): void
    {
        $denied = false;
        foreach (self::DENY_READ_PATTERNS as $pattern) {
            if (preg_match($pattern, $name) === 1) {
                $denied = true;
                break;
            }
        }

        if (!(bool) apply_filters('loopress_option_readable', !$denied, $name)) {
            // phpcs:disable WordPress.Security.EscapeOutput.ExceptionNotEscaped -- JSON for the CLI, never HTML: esc_html() would print &quot; (see phpcs.xml.dist).
            throw new ProtectedOptionException(
                "\"{$name}\" looks like a stored secret and is not readable through the option resource. " .
                'Allow it explicitly with the loopress_option_readable filter if that is wrong.',
            );
            // phpcs:enable WordPress.Security.EscapeOutput.ExceptionNotEscaped
        }
    }

    // Refuses a value holding a well-known credential format (see CredentialPatterns), or a filled
    // CREDENTIAL_FIELD, scalar or nested in an array or object. The message names the format and the path inside the value,
    // never the value itself. The same loopress_option_readable filter overrides it.
    private function assertValueReadable(string $name, mixed $value): void
    {
        $found = $this->findCredential($value, '', 0);

        if ($found !== null && !(bool) apply_filters('loopress_option_readable', false, $name)) {
            [$rule, $path] = $found;
            $where = $path === '' ? 'its value' : "its value at \"{$path}\"";
            $rule  = $rule === '' ? 'a credential field name' : $rule;
            // phpcs:disable WordPress.Security.EscapeOutput.ExceptionNotEscaped -- JSON for the CLI, never HTML: esc_html() would print &quot; (see phpcs.xml.dist).
            throw new ProtectedOptionException(
                "\"{$name}\" holds what looks like a credential ({$rule}) in {$where} and is not readable through the option resource. " .
                'Allow it explicitly with the loopress_option_readable filter if that is wrong.',
            );
            // phpcs:enable WordPress.Security.EscapeOutput.ExceptionNotEscaped
        }
    }

    // Returns [rule id ("" for a CREDENTIAL_FIELD), path ("" for the root, "a.b.0" nested)] of the
    // first string matching a credential format or held by a credential field, or null. Depth-capped so a self-referencing object cannot loop.
    /** @return array{string, string}|null */
    private function findCredential(mixed $value, string $path, int $depth): ?array
    {
        if (is_string($value)) {
            foreach (CredentialPatterns::RULES as $rule => $pattern) {
                if (preg_match($pattern, $value) === 1) {
                    return [$rule, $path];
                }
            }

            return null;
        }

        if ($depth >= 32 || (!is_array($value) && !is_object($value))) {
            return null;
        }

        $children = is_array($value) ? $value : get_object_vars($value);
        foreach ($children as $key => $child) {
            $childPath = $path === '' ? (string) $key : "{$path}.{$key}";
            $found     = $this->findCredential($child, $childPath, $depth + 1);
            if ($found === null && is_string($child) && $child !== '' && preg_match(self::CREDENTIAL_FIELD, (string) $key) === 1) {
                $found = ['', $childPath];
            }
            if ($found !== null) {
                return $found;
            }
        }

        return null;
    }

    // Refuses to write a core option that changes site behaviour, or any loopress_* option
    // (owned by the plugin's own settings), so a generic write primitive is not an escalation
    // path. Re-allow a specific name via the loopress_option_writable filter.
    private function assertWritable(string $name): void
    {
        // `wp_user_roles` (or `<prefix>user_roles` on a custom table prefix / per-site in
        // multisite) is the role -> capability map: writing it re-grants capabilities to any
        // role, a privilege change. Matched categorically by suffix rather than enumerated, so a
        // custom prefix can't slip past a hard-coded name.
        $denied = in_array($name, self::DENY_WRITE_NAMES, true)
            || str_starts_with($name, 'loopress_')
            || str_ends_with($name, 'user_roles');

        if (!(bool) apply_filters('loopress_option_writable', !$denied, $name)) {
            throw new ProtectedOptionException(esc_html(
                "\"{$name}\" is a protected option and cannot be written through the option resource. " .
                'Allow it explicitly with the loopress_option_writable filter if you need to.',
            ));
        }
    }

    // Recurses through arrays only: a value holding anything else (a PHP object, a resource) has
    // no lossless JSON representation, and json_encode()-ing it anyway (WP_REST_Response's own
    // behavior) would silently produce something other than the real value instead of failing.
    private function assertJsonSafe(string $name, mixed $value): void
    {
        if ($value === null || is_scalar($value)) {
            return;
        }

        if (is_array($value)) {
            foreach ($value as $item) {
                $this->assertJsonSafe($name, $item);
            }

            return;
        }

        throw new UnsupportedOptionValueException(esc_html(
            "Option \"{$name}\" holds a PHP object, not plain JSON-safe data. Loopress cannot manage this option generically.",
        ));
    }
}
