<?php

declare(strict_types=1);

namespace Loopress\Api\Infrastructure;

use Loopress\Api\ApiNamespace;
use Loopress\Shared\AbstractFilesDirectory;

/**
 * wp-content/loopress/api/: where custom route files live on the filesystem. See
 * AbstractFilesDirectory for the mechanics; mirrors Dependencies\Infrastructure\
 * LoopressEnvironment's own wp-content/loopress/ directory.
 */
class ApiDirectory extends AbstractFilesDirectory
{
    public const string SUBDIR = 'api';

    // Written by RouteLoader at the end of every loadAndRegister() pass (autoload on, like the
    // hooks one AbstractFileLoader writes on every request, see AutoloadedOptions), overwritten
    // in full each time so a file that failed last boot and loads clean this time drops off
    // without any separate "resolved" state to track. Read by ApiFilesController::list_files()
    // to annotate the "API Routes" view with per-file load failures.
    public const string LOAD_ERRORS_OPTION = 'loopress_api_load_errors';

    // WordPress loaded the options before this request waited for the lock: drop them, so a push
    // and a namespace change each check against what the other has just written.
    public function exclusively(callable $work): mixed
    {
        return parent::exclusively(static function () use ($work): mixed {
            wp_cache_delete('alloptions', 'options');
            wp_cache_delete('notoptions', 'options');
            wp_cache_delete(ApiNamespace::OPTION, 'options');

            return $work();
        });
    }

    // Only the root index.php is the anti-listing guard; a nested one is a route file.
    protected function isIgnoredFile(string $relativePath): bool
    {
        return $relativePath === 'index.php';
    }

    // 'search.v2' serves /search under version 2 of the namespace, see ApiNamespace::forVersion().
    private const string VERSION_SUFFIX = '/\.v([1-9][0-9]*)$/';

    /** The version the file name asks for, null when it has no '.vN' suffix. */
    public static function version(string $slug): ?string
    {
        return preg_match(self::VERSION_SUFFIX, $slug, $matches) === 1 ? $matches[1] : null;
    }

    // The route a slug resolves to, before RouteLoader turns each segment into a regex: the
    // version suffix picks the namespace, not the path, and a
    // trailing 'index' segment names its parent directory, so 'orders/index' and 'orders' are
    // the same route. Shared by RouteLoader (registration) and ApiFilesController (push-time
    // collision check) so both agree on what "the same route" means.
    public static function routeSlug(string $slug): string
    {
        $path = preg_replace(self::VERSION_SUFFIX, '', $slug) ?? $slug;

        return preg_replace('#/index$#', '', $path) ?? $path;
    }
}
