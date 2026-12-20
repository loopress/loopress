<?php

declare(strict_types=1);

namespace Loopress\Dependencies;

use Loopress\Contract\Module;
use Loopress\Dependencies\Service\ComposerService;
use Loopress\Shared\SiteHealth;

final readonly class ComposerModule implements Module
{
    // plugin, theme version and library pushes all land in this one file, through /composer/sync.
    private const array COMPOSER_JSON_ROUTES = ['/composer/json'];
    private const string AUDIT_TRANSIENT      = 'loopress_audit_notifications';

    /** @psalm-api built by the DI container */
    public function __construct(
        private ComposerService $service,
        private ComposerController $controller,
        private ?string $autoloadError,
    ) {}

    public function boot(): void
    {
        // Push log entries reported by this feature's `lps` command (the shared Pushes module
        // reads them through this filter, never referenced from here by class).
        add_filter('loopress_push_resources', static fn(array $resources): array => $resources + [
            'plugin:push'        => ['label' => 'Plugins', 'routes' => self::COMPOSER_JSON_ROUTES],
            'theme:version:push' => ['label' => 'Theme versions', 'routes' => self::COMPOSER_JSON_ROUTES],
            'composer:push'      => ['label' => 'Composer packages', 'routes' => self::COMPOSER_JSON_ROUTES],
        ]);

        add_action('rest_api_init', fn() => $this->controller->register_routes());
        add_filter('loopress_notifications', [$this, 'addNotifications']);

        // The shared AdminPageModule never references this module: it announces its
        // autoload health through this filter instead.
        add_filter('loopress_admin_data', function (array $data): array {
            $data['autoloadError']   = $this->autoloadError;
            $data['fileModsAllowed'] = ComposerController::fileModsAllowed();
            $data['composerWritable'] = ComposerController::composerWritable();

            return $data;
        });

        SiteHealth::register(
            'loopress_composer',
            __('Loopress Composer dependencies', 'loopress'),
            'dependencies',
            fn(): array => $this->service->getDiagnostics()['issues'],
        );
    }

    /**
     * The autoload error, the diagnostics and the audit, as the Overview shows them. A failure to
     * read one (no composer binary, no network for the audit) adds nothing: a badge is a hint.
     *
     * @param list<array<string, string>> $items
     * @return list<array<string, string>>
     *
     * @psalm-api a WordPress filter callback: WordPress reads the return value
     */
    public function addNotifications(array $items): array
    {
        if ($this->autoloadError !== null) {
            $items[] = ['id' => 'composer-autoload', 'status' => 'error', 'label' => __('The Composer autoload failed to load', 'loopress'), 'fix' => 'lps composer push'];
        }

        try {
            $issues = $this->service->getDiagnostics()['issues'];
        } catch (\Throwable) {
            $issues = []; // Left out, see above.
        }
        foreach ($issues as $issue) {
            $items[] = ['id' => 'composer-' . $issue['code'], 'status' => 'warning', 'label' => $issue['message']];
        }

        return [...$items, ...$this->auditNotifications()];
    }

    /**
     * Cached: the audit runs `composer audit`, too slow for every admin screen. A change to the
     * dependencies shows in the badge within the cache time, the Overview itself is always live.
     *
     * @return list<array<string, string>>
     */
    private function auditNotifications(): array
    {
        // Per locale: the labels are cached already translated.
        $key    = self::AUDIT_TRANSIENT . '_' . determine_locale();
        $cached = get_transient($key);
        if (is_array($cached)) {
            /** @var list<array<string, string>> $cached */
            return $cached;
        }

        $items = [];
        try {
            $audit = $this->service->audit();
            $count = 0;
            foreach (is_array($audit['advisories']) ? $audit['advisories'] : [] as $list) {
                $count += is_array($list) ? count($list) : 0;
            }
            if ($count > 0) {
                $items[] = [
                    'id'     => 'composer-advisories',
                    'status' => 'error',
                    /* translators: %d: how many security advisories were found. */
                    'label'  => sprintf(_n('%d security advisory', '%d security advisories', $count, 'loopress'), $count),
                    'fix'    => 'composer update && lps composer push',
                ];
            }
            foreach (array_keys(is_array($audit['abandoned']) ? $audit['abandoned'] : []) as $package) {
                $items[] = [
                    'id'     => 'composer-abandoned-' . $package,
                    'status' => 'warning',
                    /* translators: %s: a Composer package name. */
                    'label'  => sprintf(__('Abandoned package: %s', 'loopress'), $package),
                ];
            }
        } catch (\Throwable) {
            $items = []; // Cached empty below, so a failing audit is not retried on every screen.
        }
        set_transient($key, $items, 15 * MINUTE_IN_SECONDS);

        return $items;
    }
}
