<?php

declare(strict_types=1);

namespace Loopress\Shared;

/**
 * Options the plugin reads on every request, front end included, kept in WordPress's autoload
 * cache so reading them costs no query. An option missing from the database misses that cache
 * too, and without a persistent object cache WordPress queries it again on every request: each
 * one is created up front with its empty value. A row written earlier with autoload off is
 * rewritten with autoload on.
 *
 * Each module adds its own options through the `loopress_autoloaded_options` filter (name =>
 * empty value), so an edition only creates the options of the features it ships. The work runs
 * once per set of names: an autoloaded marker holds the last set done (its names).
 */
final class AutoloadedOptions
{
    public const string FILTER = 'loopress_autoloaded_options';

    public const string MARKER_OPTION = 'loopress_autoloaded_options';

    public static function ensure(): void
    {
        $defaults = self::defaults();
        $names    = array_keys($defaults);
        sort($names);
        $signature = implode(',', $names);
        if (get_option(self::MARKER_OPTION) === $signature) {
            return;
        }

        $autoloaded = wp_load_alloptions();
        $missing    = new \stdClass();
        $done       = true;
        foreach ($defaults as $name => $empty) {
            if (array_key_exists($name, $autoloaded)) {
                continue;
            }

            $value = get_option($name, $missing);
            if ($value === $missing) {
                self::forgetMissing($name);
            } else {
                // update_option() leaves the autoload flag alone when the value is unchanged,
                // and wp_set_option_autoload_values() needs WordPress 6.4.
                delete_option($name);
            }
            $done = add_option($name, $value === $missing ? $empty : $value, '', true) && $done;
        }

        // A failed insert (or one another request won) is tried again on the next request.
        if ($done) {
            update_option(self::MARKER_OPTION, $signature, true);
        }
    }

    // add_option() skips its own existence check for a name cached as missing, and its INSERT ...
    // ON DUPLICATE KEY UPDATE would then overwrite a value another request saved since the read
    // above (a declaration, the rewrite flush flag). Without the cached miss it reads the row
    // again and leaves an existing one alone.
    private static function forgetMissing(string $name): void
    {
        $notoptions = wp_cache_get('notoptions', 'options');
        if (is_array($notoptions) && array_key_exists($name, $notoptions)) {
            unset($notoptions[$name]);
            wp_cache_set('notoptions', $notoptions, 'options');
        }
    }

    /** @return array<string, mixed> */
    private static function defaults(): array
    {
        $defaults = apply_filters(self::FILTER, []);
        $result   = [];
        foreach (is_array($defaults) ? $defaults : [] as $name => $empty) {
            if (is_string($name) && $name !== '') {
                $result[$name] = $empty;
            }
        }

        return $result;
    }
}
