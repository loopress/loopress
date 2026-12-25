<?php

declare(strict_types=1);

namespace Loopress\SiteReport;

/**
 * The site token pasted from the console, and the home_url() it was connected from. Neither
 * option is autoloaded: they are only read by the settings route and the twice-daily cron.
 */
final class SiteToken
{
    public const string OPTION     = 'loopress_site_token';
    public const string URL_OPTION = 'loopress_site_token_url';
    public const string PREFIX     = 'lps_site_';

    // New on every save: tells a reconnection with the same token from the connection before it.
    public const string CONNECTION_OPTION = 'loopress_site_connection';

    public static function get(): string
    {
        $token = get_option(self::OPTION, '');

        return is_string($token) ? $token : '';
    }

    /** Read from the database: another request may have reconnected during this one. */
    public static function connection(): string
    {
        wp_cache_delete(self::CONNECTION_OPTION, 'options');
        wp_cache_delete('notoptions', 'options');
        $connection = get_option(self::CONNECTION_OPTION, '');

        return is_string($connection) ? $connection : '';
    }

    public static function isValidFormat(string $token): bool
    {
        return preg_match('/^lps_site_[0-9a-f]{16,128}$/', $token) === 1;
    }

    public static function save(string $token): void
    {
        update_option(self::OPTION, $token, false);
        update_option(self::URL_OPTION, home_url(), false);
        update_option(self::CONNECTION_OPTION, bin2hex(random_bytes(8)), false);
    }

    public static function clear(): void
    {
        delete_option(self::OPTION);
        delete_option(self::URL_OPTION);
        delete_option(self::CONNECTION_OPTION);
    }

    /** Never the token in clear: only its prefix and last 4 characters. */
    public static function masked(string $token): ?string
    {
        return $token === '' ? null : self::PREFIX . '…' . substr($token, -4);
    }
}
