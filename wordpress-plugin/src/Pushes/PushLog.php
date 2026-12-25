<?php

declare(strict_types=1);

namespace Loopress\Pushes;

use Loopress\Shared\Narrow;
use WP_REST_Request;

/**
 * What the CLI pushed to this site, and whether it changed since. The CLI reports each
 * successful `lps <resource> push` once, at the end (see the CLI's PushCommand): one entry per
 * command, not per HTTP request, since a single `lps acf push` sends one request per field group.
 *
 * The outside change check fingerprints the same Loopress REST routes the CLI reads its state from, right
 * after the push and again on demand: any difference means the resource changed outside the CLI
 * (wp-admin, WP-CLI, another plugin), whatever the path, without listening to one WordPress hook
 * per resource. A resource with no reliable route (option values, theme styles, which live in
 * WordPress core) has no fingerprint and reports whether it changed outside as unknown.
 *
 * A fingerprint is only comparable on the site and the software it was taken on: it records the
 * home URL and the versions of WordPress, Loopress and the plugins whose routes are read. After a
 * clone to another URL, or an update that may change what a route returns (new default keys in an
 * ACF field group), the outside change check is unknown (null) until the next push, never a false positive.
 */
class PushLog
{
    public const string OPTION = 'loopress_push_log';

    private const int MAX_ENTRIES = 50;

    /** Version constants of the plugins behind the fingerprinted routes. */
    private const array VERSION_CONSTANTS = ['loopress' => 'LOOPRESS_VERSION', 'acf' => 'ACF_VERSION', 'wpforms' => 'WPFORMS_VERSION'];

    public const string RESOURCES_FILTER = 'loopress_push_resources';

    /**
     * CLI command id => what to show, which GET routes (under loopress/v1) describe it, and which
     * admin screens edit it (substrings of the screen id). Only these ids are accepted, so a client
     * cannot fill the log with arbitrary labels. Loopress Full's modules add their own resources
     * through RESOURCES_FILTER, so this shared list never names a Full-only feature.
     */
    private const array RESOURCES = [
        'acf:push'         => [
            'label'   => 'ACF',
            'routes'  => ['/acf/field-groups', '/acf/post-types', '/acf/taxonomies', '/acf/options-pages'],
            'screens' => ['acf-field-group', 'acf-post-type', 'acf-taxonomy', 'acf-ui-options-page'],
        ],
        'menu:push'        => ['label' => 'Menus', 'routes' => ['/menus', '/menu-locations'], 'screens' => ['nav-menus']],
        'cpt:push'         => ['label' => 'Custom post types', 'routes' => ['/post-types']],
        'taxonomy:push'    => ['label' => 'Taxonomies', 'routes' => ['/taxonomies']],
        'meta:push'        => ['label' => 'Post meta', 'routes' => ['/post-meta']],
        'role:push'        => ['label' => 'Roles', 'routes' => ['/roles']],
        // Option values have no list route to fingerprint (GET /options lists names only).
        'option:push'      => ['label' => 'Options', 'routes' => []],
        'form:push'        => ['label' => 'Forms', 'routes' => ['/forms'], 'screens' => ['wpforms']],
        // Global Styles go through WordPress core's own REST API, nothing Loopress can fingerprint.
        'theme:style:push' => ['label' => 'Global Styles', 'routes' => []],
    ];

    public function __construct(private readonly ?string $lockPath = null) {}

    /** @return array<string, array{label: string, routes: list<string>, screens?: list<string>}> */
    public static function resources(): array
    {
        /** @var array<string, array{label: string, routes: list<string>, screens?: list<string>}> */
        return apply_filters(self::RESOURCES_FILTER, self::RESOURCES);
    }

    /** The push command owning an admin screen, null when no pushed resource is edited there. */
    public static function resourceForScreen(string $screenId): ?string
    {
        foreach (self::resources() as $resource => $definition) {
            foreach ($definition['screens'] ?? [] as $needle) {
                if (str_contains($screenId, $needle)) {
                    return $resource;
                }
            }
        }

        return null;
    }

    /** @return array{resource: string, label: string, at: string, user: string, appPassword: ?string} */
    public function record(string $command): array
    {
        $entry = [
            'resource'    => $command,
            'label'       => self::resources()[$command]['label'],
            'at'          => gmdate('c'),
            'user'        => wp_get_current_user()->display_name,
            'appPassword' => $this->appPasswordName(),
        ];

        // Read-modify-write under a lock, so two pushes at the same moment don't lose an entry.
        $this->locked(function () use ($command, $entry): void {
            $log = $this->read();
            array_unshift($log['entries'], $entry);
            $log['entries'] = array_slice($log['entries'], 0, self::MAX_ENTRIES);

            $hash = $this->fingerprint($command);
            if ($hash !== null) {
                $log['fingerprints'][$command] = ['hash' => $hash, 'url' => home_url(), 'versions' => $this->versions()];
            }

            update_option(self::OPTION, $log, false);
        });

        return $entry;
    }

    /**
     * Most recent push first, plus each pushed resource's latest push and `changedOutside`: true
     * when it changed since that push, false when it did not, null when it can't be told.
     * `drift` carries the same value for one more release (the old name).
     *
     * @return array{entries: list<array<string, mixed>>, resources: list<array<string, mixed>>}
     */
    public function summary(): array
    {
        $log         = $this->read();
        $definitions = self::resources();
        $resources   = [];

        foreach ($log['entries'] as $entry) {
            $resource = $entry['resource'];
            if (isset($resources[$resource]) || !isset($definitions[$resource])) {
                continue;
            }

            $stored = $log['fingerprints'][$resource] ?? null;
            $changedOutside = null;
            if ($stored !== null && $this->comparable($stored)) {
                $now   = $this->fingerprint($resource, true);
                $changedOutside = $now === null ? null : $now !== $stored['hash'];
            }

            $resources[$resource] = [
                'resource' => $resource,
                'label'    => $definitions[$resource]['label'],
                'command'  => 'lps ' . str_replace(':', ' ', $resource),
                'lastPush' => $entry,
                'changedOutside' => $changedOutside,
                'drift'    => $changedOutside,
            ];
        }

        return ['entries' => $log['entries'], 'resources' => array_values($resources)];
    }

    /**
     * When each logged push happened, latest first, and nothing else about it.
     *
     * @return list<string>
     */
    public function dates(): array
    {
        return array_column($this->read()['entries'], 'at');
    }

    /** @return array{resource: string, label: string, at: string, user: string, appPassword: ?string}|null The latest push of $command (of any resource when null), null when never pushed. */
    public function lastPush(?string $command = null): ?array
    {
        foreach ($this->read()['entries'] as $entry) {
            if ($command === null || $entry['resource'] === $command) {
                return $entry;
            }
        }

        return null;
    }

    /** @param array{hash: string, url: string, versions: array<string, string>} $stored */
    private function comparable(array $stored): bool
    {
        return $stored['url'] === home_url() && $stored['versions'] === $this->versions();
    }

    /** @return array<string, string> */
    private function versions(): array
    {
        global $wp_version;

        $versions = ['wordpress' => Narrow::string($wp_version ?? '')];
        foreach (self::VERSION_CONSTANTS as $name => $constant) {
            $versions[$name] = defined($constant) ? Narrow::string(constant($constant)) : '';
        }
        ksort($versions);

        return $versions;
    }

    /** @param callable(): void $work */
    private function locked(callable $work): void
    {
        $path = $this->lockPath ?? WP_CONTENT_DIR . '/loopress/push-log.lock';
        if (!is_dir(dirname($path))) {
            wp_mkdir_p(dirname($path));
        }

        // Local lock file, not a remote URL; flock() needs a real stream handle, like
        // AbstractFilesDirectory::exclusively().
        $handle = fopen($path, 'c'); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fopen -- a lock file: flock() needs a real handle, WP_Filesystem has none
        if ($handle !== false && !$this->acquire($handle)) {
            fclose($handle); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fclose -- closes the flock() handle opened above
            $handle = false;
        }

        if ($handle === false) {
            // The log is a convenience: a lock that can't be taken in time must not fail or
            // stall the push.
            $work();

            return;
        }

        try {
            $work();
        } finally {
            flock($handle, LOCK_UN);
            fclose($handle); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fclose -- closes the flock() handle opened above
        }
    }

    /** @param resource $handle Waits at most about 5 seconds, so a slow request elsewhere can't stall this one. */
    private function acquire($handle): bool
    {
        for ($attempt = 0; $attempt < 50; ++$attempt) {
            if (flock($handle, LOCK_EX | LOCK_NB)) {
                return true;
            }
            usleep(100000);
        }

        return false;
    }

    private function fingerprint(string $command, bool $failOnError = false): ?string
    {
        $routes = self::resources()[$command]['routes'] ?? [];
        if ($routes === []) {
            return null;
        }

        // The same responses the CLI reads, errors included: a route answering the same error
        // twice (ACF not active, say) is stable, one that starts or stops failing is a change.
        // Comparing for drift ($failOnError), an error means the current state could not be read
        // (a scheduled run has no admin session, so a manage_options route answers 403): unknown,
        // never a hash of the error body that would differ from the one stored at push time.
        $data = [];
        foreach ($routes as $route) {
            /** @psalm-suppress InvalidArgument WP_REST_Request's stub template defaults to array<string, mixed> on new, rest_do_request()'s param to array<array-key, mixed>: the same class, Psalm only sees two invariant template types. */
            $response = rest_do_request(new WP_REST_Request('GET', '/loopress/v1' . $route));
            if ($failOnError && $response->is_error()) {
                return null;
            }
            $data[] = $response->get_data();
        }

        // A change detector, not a security boundary, but sha256 costs nothing over md5 here.
        return hash('sha256', (string) wp_json_encode($data));
    }

    // The name the admin gave the application password this push authenticated with, so the
    // log tells "CI" from "office laptop" even when both use the same WordPress account.
    private function appPasswordName(): ?string
    {
        $uuid = rest_get_authenticated_app_password();
        if (!is_string($uuid) || $uuid === '') {
            return null;
        }

        $password = \WP_Application_Passwords::get_user_application_password(get_current_user_id(), $uuid);

        return is_array($password) ? $password['name'] : null;
    }

    /** @return array{entries: list<array{resource: string, label: string, at: string, user: string, appPassword: ?string}>, fingerprints: array<string, array{hash: string, url: string, versions: array<string, string>}>} */
    private function read(): array
    {
        $log          = get_option(self::OPTION, []);
        $entries      = is_array($log) ? ($log['entries'] ?? null) : null;
        $fingerprints = is_array($log) ? ($log['fingerprints'] ?? null) : null;

        return [
            'entries'      => array_values(array_filter(array_map($this->validEntry(...), is_array($entries) ? $entries : []))),
            'fingerprints' => array_filter(array_map($this->validFingerprint(...), Narrow::map($fingerprints))),
        ];
    }

    /** @return array{hash: string, url: string, versions: array<string, string>}|null */
    private function validFingerprint(mixed $fingerprint): ?array
    {
        $map  = Narrow::map($fingerprint);
        $hash = $map['hash'] ?? null;
        $url  = $map['url'] ?? null;
        if (!is_string($hash) || !is_string($url)) {
            return null;
        }

        return ['hash' => $hash, 'url' => $url, 'versions' => Narrow::stringMap($map['versions'] ?? null)];
    }

    /** @return array{resource: string, label: string, at: string, user: string, appPassword: ?string}|null */
    private function validEntry(mixed $entry): ?array
    {
        if (!is_array($entry)) {
            return null;
        }

        $resource    = $entry['resource'] ?? null;
        $label       = $entry['label'] ?? null;
        $at          = $entry['at'] ?? null;
        $user        = $entry['user'] ?? null;
        $appPassword = $entry['appPassword'] ?? null;
        if (!is_string($resource) || !is_string($label) || !is_string($at) || !is_string($user)) {
            return null;
        }
        if ($appPassword !== null && !is_string($appPassword)) {
            return null;
        }

        // A label renamed since the push was recorded shows its current name.
        $label = self::resources()[$resource]['label'] ?? $label;

        return ['resource' => $resource, 'label' => $label, 'at' => $at, 'user' => $user, 'appPassword' => $appPassword];
    }
}
