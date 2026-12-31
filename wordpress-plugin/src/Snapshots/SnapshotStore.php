<?php

declare(strict_types=1);

namespace Loopress\Snapshots;

use Loopress\Shared\Narrow;

// phpcs:disable WordPress.DB.DirectDatabaseQuery -- the snapshots live in a table of their own: there is no WordPress API for it, and a restore point must never be served from a cache.

/**
 * The restore points the CLI builds around each push (`lps <resource> push`), kept in the site's
 * own database so a rollback and the outside-edit guard work from CI, a teammate's laptop and MCP,
 * not only from the machine that pushed. One row per snapshot: resource, the site URL it was taken
 * on, creation time, and the before / after states (plus what the push sent when the site cannot
 * give it back).
 *
 * Every row carries home_url(): a row copied to another URL by a host clone is never listed, read
 * or restored there, same reasoning as PushLog's fingerprint. Only the last RETENTION snapshots of
 * a resource are kept, and one bigger than MAX_BYTES is refused (an option snapshot can be large).
 */
class SnapshotStore
{
    public const string DB_VERSION_OPTION = 'loopress_snapshots_db_version';

    public const string DB_VERSION = '2';

    public const int RETENTION = 10;

    public const int MAX_BYTES = 1048576;

    private const string MISSING_OPTION = 'loopress_snapshots_missing';

    public static function table(): string
    {
        /** @var \wpdb $wpdb */
        global $wpdb;

        return $wpdb->prefix . 'loopress_snapshots';
    }

    /**
     * Creates or updates the table when this plugin version expects a newer schema. The plugin
     * updates in place with no activation hook run, so every entry point calls this first: one
     * autoloaded option read once the table is current.
     */
    private function migrate(): void
    {
        if (get_option(self::DB_VERSION_OPTION) === self::DB_VERSION) {
            return;
        }

        /** @var \wpdb $wpdb */
        global $wpdb;

        require_once ABSPATH . 'wp-admin/includes/upgrade.php';

        $table   = self::table();
        $charset = $wpdb->get_charset_collate();
        dbDelta("CREATE TABLE {$table} (
            id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
            resource varchar(64) NOT NULL,
            site_url varchar(255) NOT NULL,
            created_at datetime NOT NULL,
            before_state longtext NOT NULL,
            after_state longtext NOT NULL,
            payload longtext NULL,
            by_code_author tinyint(1) NOT NULL DEFAULT 0,
            PRIMARY KEY  (id),
            KEY resource_site (resource, site_url(191))
        ) {$charset};");

        // dbDelta() reports no failure: only a table that exists with its last column is recorded as
        // migrated, so a request after a restored permission retries.
        if ($wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $wpdb->esc_like($table))) === $table
            && $wpdb->get_var($wpdb->prepare('SHOW COLUMNS FROM %i LIKE %s', $table, $wpdb->esc_like('by_code_author'))) === 'by_code_author') {
            update_option(self::DB_VERSION_OPTION, self::DB_VERSION, true);
        }
    }

    /**
     * @param array<array-key, mixed> $before
     * @param array<array-key, mixed> $after
     * @param array<array-key, mixed>|null $payload
     * @param bool $byCodeAuthor Whether the user saving it may change code (RequiresCodeCapability), never taken from the request body.
     * @return array{id: int, resource: string, createdAt: string}
     * @throws SnapshotTooLargeException
     * @throws \RuntimeException When the database refuses the row.
     */
    public function add(string $kind, array $before, array $after, ?array $payload, bool $byCodeAuthor): array
    {
        $encoded = [
            'before'  => (string) wp_json_encode($before),
            'after'   => (string) wp_json_encode($after),
            'payload' => $payload === null ? null : (string) wp_json_encode($payload),
        ];

        $size = strlen($encoded['before']) + strlen($encoded['after']) + strlen($encoded['payload'] ?? '');
        if ($size > self::MAX_BYTES) {
            $this->recordMissing($kind);
            throw new SnapshotTooLargeException($size); // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- an integer, JSON for the CLI, never HTML
        }

        $this->migrate();

        /** @var \wpdb $wpdb */
        global $wpdb;

        $createdAt = gmdate('Y-m-d H:i:s');
        $inserted = $wpdb->insert(self::table(), [
            'resource'     => $kind,
            'site_url'     => home_url(),
            'created_at'   => $createdAt,
            'before_state' => $encoded['before'],
            'after_state'  => $encoded['after'],
            'payload'      => $encoded['payload'],
            'by_code_author' => $byCodeAuthor ? 1 : 0,
        ]);
        if ($inserted === false) {
            throw new SnapshotStoreException('The snapshot could not be stored'); // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- constant text, JSON for the CLI
        }
        $id = (int) $wpdb->insert_id;

        $this->prune($kind);
        $this->forgetMissing($kind);

        return ['id' => $id, 'resource' => $kind, 'createdAt' => $createdAt];
    }

    /**
     * When the last push of this resource left no snapshot here (over MAX_BYTES, or the CLI says its
     * upload failed), null once a later one is stored. Without it, an older snapshot would pass for the last push's.
     */
    public function missingSince(string $kind): ?string
    {
        $since = $this->siteMissing(Narrow::map(get_option(self::MISSING_OPTION, [])))[$kind] ?? null;

        return is_string($since) ? $since : null;
    }

    /** @throws SnapshotStoreException When the marker cannot be written. */
    public function recordMissing(string $kind): void
    {
        $all = Narrow::map(get_option(self::MISSING_OPTION, []));
        $all[home_url()] = [$kind => gmdate('Y-m-d H:i:s')] + $this->siteMissing($all);
        // false also means "unchanged" (same second): only a different stored value is a failure.
        if (!update_option(self::MISSING_OPTION, $all, false) && get_option(self::MISSING_OPTION, []) !== $all) {
            throw new SnapshotStoreException('The missing snapshot could not be recorded'); // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- constant text, JSON for the CLI
        }
    }

    private function forgetMissing(?string $kind): void
    {
        $all  = Narrow::map(get_option(self::MISSING_OPTION, []));
        $site = $this->siteMissing($all);
        if ($site === [] || ($kind !== null && !isset($site[$kind]))) {
            return;
        }

        $all[home_url()] = $kind === null ? [] : array_diff_key($site, [$kind => true]);
        update_option(self::MISSING_OPTION, $all, false);
    }

    /**
     * @param array<string, mixed> $all
     * @return array<array-key, mixed> Not Narrow::map(): PHP turns a resource named "123" into an int key.
     */
    private function siteMissing(array $all): array
    {
        $site = $all[home_url()] ?? [];

        return is_array($site) ? $site : [];
    }

    /** @return list<array{id: int, resource: string, createdAt: string}> Newest first, this site's URL only. */
    public function list(?string $kind): array
    {
        $this->migrate();

        /** @var \wpdb $wpdb */
        global $wpdb;

        $table = self::table();
        $rows  = $kind === null
            ? $wpdb->get_results($wpdb->prepare('SELECT id, resource, created_at FROM %i WHERE site_url = %s ORDER BY id DESC', $table, home_url()), ARRAY_A)
            : $wpdb->get_results($wpdb->prepare('SELECT id, resource, created_at FROM %i WHERE site_url = %s AND resource = %s ORDER BY id DESC', $table, home_url(), $kind), ARRAY_A);

        $summaries = [];
        foreach (is_array($rows) ? $rows : [] as $row) {
            $row         = Narrow::map($row);
            $summaries[] = [
                'id'        => Narrow::int($row['id'] ?? 0),
                'resource'  => Narrow::string($row['resource'] ?? ''),
                'createdAt' => Narrow::string($row['created_at'] ?? ''),
            ];
        }

        return $summaries;
    }

    /** @return array{id: int, resource: string, createdAt: string, before: array<array-key, mixed>, after: array<array-key, mixed>, payload: array<array-key, mixed>|null, byCodeAuthor: bool}|null `byCodeAuthor` is false for a row saved before the column. */
    public function find(int $id): ?array
    {
        $this->migrate();

        /** @var \wpdb $wpdb */
        global $wpdb;

        $table = self::table();
        $row   = $wpdb->get_row($wpdb->prepare('SELECT * FROM %i WHERE id = %d AND site_url = %s', $table, $id, home_url()), ARRAY_A);
        if (!is_array($row)) {
            return null;
        }

        $row = Narrow::map($row);

        return [
            'id'        => Narrow::int($row['id'] ?? 0),
            'resource'  => Narrow::string($row['resource'] ?? ''),
            'createdAt' => Narrow::string($row['created_at'] ?? ''),
            'before'    => $this->decode($row['before_state'] ?? null) ?? [],
            'after'     => $this->decode($row['after_state'] ?? null) ?? [],
            'payload'   => $this->decode($row['payload'] ?? null),
            'byCodeAuthor' => Narrow::int($row['by_code_author'] ?? 0) === 1,
        ];
    }

    /** Deletes this site's snapshots (one resource, or all of them) and returns how many. */
    public function clear(?string $kind): int
    {
        $this->migrate();

        /** @var \wpdb $wpdb */
        global $wpdb;

        $table   = self::table();
        $deleted = $kind === null
            ? $wpdb->query($wpdb->prepare('DELETE FROM %i WHERE site_url = %s', $table, home_url()) ?? '') // phpcs:ignore WordPress.DB.PreparedSQL.NotPrepared -- prepare() answers null only on a bad placeholder count, query() wants a string
            : $wpdb->query($wpdb->prepare('DELETE FROM %i WHERE site_url = %s AND resource = %s', $table, home_url(), $kind) ?? ''); // phpcs:ignore WordPress.DB.PreparedSQL.NotPrepared -- see above
        if ($deleted === false) {
            throw new SnapshotStoreException('The snapshots could not be deleted'); // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- constant text, JSON for the CLI
        }

        $this->forgetMissing($kind);

        return Narrow::int($deleted);
    }

    private function prune(string $kind): void
    {
        /** @var \wpdb $wpdb */
        global $wpdb;

        $table = self::table();
        $ids   = $wpdb->get_col($wpdb->prepare('SELECT id FROM %i WHERE site_url = %s AND resource = %s ORDER BY id DESC', $table, home_url(), $kind));
        $stale = array_map(Narrow::int(...), array_slice($ids, self::RETENTION));
        foreach ($stale as $id) {
            $wpdb->query($wpdb->prepare('DELETE FROM %i WHERE id = %d', $table, $id) ?? ''); // phpcs:ignore WordPress.DB.PreparedSQL.NotPrepared -- see above
        }
    }

    /** @return array<array-key, mixed>|null Keys stay as decoded: an object keyed "123" is a valid state. */
    private function decode(mixed $json): ?array
    {
        if (!is_string($json)) {
            return null;
        }

        $decoded = json_decode($json, true);

        return is_array($decoded) ? $decoded : null;
    }
}
