<?php

declare(strict_types=1);

namespace Loopress\Apps\Infrastructure;

use Loopress\Shared\Narrow;

/**
 * The `loopress_apps` option: the source of truth for what the front end should mount, kept
 * separate from the files on disk so a half-finished `lps app push` (assets uploaded, commit
 * not yet run) never changes what visitors see. `AppsController` is the only writer,
 * under a named lock: put() and forget() write the whole option back.
 *
 * Shape, keyed by app name:
 *   [
 *     'buildId'          => '9f2a1c7b4e10',   // content hash, also the enqueue ?ver
 *     'routing'          => 'hash',
 *     'mountSelector'    => '#loopress-app-search',
 *     'entry'            => ['scripts' => [...relPaths], 'styles' => [...relPaths]],
 *     'files'            => [['path' => ..., 'sha256' => ..., 'size' => ...], ...],
 *     'previousManifest' => [ ...same shape as 'files', the generation before this one ],
 *     'deployedAt'       => '2026-08-30T12:00:00+00:00',
 *   ]
 */
class AppStore
{
    private const string OPTION = 'loopress_apps';

    /** @return array<string, mixed> */
    public function all(): array
    {
        $value = get_option(self::OPTION, []);

        return Narrow::map($value);
    }

    /** @return array<string, mixed>|null */
    public function get(string $name): ?array
    {
        $all = $this->all();

        return isset($all[$name]) && is_array($all[$name]) ? Narrow::map($all[$name]) : null;
    }

    /**
     * Makes the next read come from the database: another request may have written the option
     * since this one loaded it. Called once the lock around a write is held.
     */
    public function refresh(): void
    {
        wp_cache_delete(self::OPTION, 'options');
        wp_cache_delete('notoptions', 'options');
    }

    /** @param array<string, mixed> $record */
    public function put(string $name, array $record): void
    {
        $all        = $this->all();
        $all[$name] = $record;
        // autoload false: only ever read on a request that renders a [loopress_app] shortcode.
        update_option(self::OPTION, $all, false);
    }

    public function forget(string $name): void
    {
        $all = $this->all();
        unset($all[$name]);
        update_option(self::OPTION, $all, false);
    }
}
