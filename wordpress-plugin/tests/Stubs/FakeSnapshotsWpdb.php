<?php

declare(strict_types=1);

namespace Loopress\Tests\Stubs;

use Loopress\Shared\Narrow;

// In-memory stand-in for the $wpdb calls SnapshotStore makes: rows kept in an array, the SQL
// matched by its shape rather than run.
final class FakeSnapshotsWpdb
{
    public string $prefix  = 'wp_';
    public int $insert_id  = 0;
    private int $deleted   = 0;
    public bool $refuseInserts = false;
    /** @var list<array<string, mixed>> */
    public array $rows = [];
    /** @var list<string> */
    public array $queries = [];
    /** @var list<string> Every table written to or read from. */
    public array $tables = [];

    public function prepare(string $query, mixed ...$args): string
    {
        $this->queries[] = $query;
        $i = 0;

        return (string) preg_replace_callback('/%[sdi]/', function (array $m) use (&$i, $args): string {
            $value = $args[$i++];
            if ($m[0] === '%i') {
                $this->tables[] = Narrow::string($value);
            }

            return match ($m[0]) {
                '%d'    => Narrow::string(Narrow::int($value)),
                '%i'    => Narrow::string($value),
                default => "'" . Narrow::string($value) . "'",
            };
        }, $query);
    }

    /** @param array<string, mixed> $data */
    public function insert(string $table, array $data): int|false
    {
        $this->tables[] = $table;
        if ($this->refuseInserts) {
            return false;
        }

        $this->insert_id = count($this->rows) + 1 + $this->deleted;
        $this->rows[]    = ['id' => $this->insert_id] + $data;

        return 1;
    }

    /** @return list<array<string, mixed>> */
    public function get_results(string $query): array
    {
        return $this->select($query);
    }

    /** @return array<string, mixed>|null */
    public function get_row(string $query): ?array
    {
        return $this->select($query)[0] ?? null;
    }

    /** @return list<string> */
    public function get_col(string $query): array
    {
        return array_map(static fn(array $row): string => Narrow::string($row['id']), $this->select($query));
    }

    public function query(string $query): int
    {
        $before = count($this->rows);
        $id = $this->match('/WHERE id = (\d+)/', $query);
        if ($id !== null) {
            $this->rows = array_values(array_filter($this->rows, static fn(array $row): bool => Narrow::string($row['id']) !== $id));
        } else {
            $url      = $this->match("/site_url = '([^']*)'/", $query);
            $resource = $this->match("/resource = '([^']*)'/", $query);
            $this->rows = array_values(array_filter($this->rows, static fn(array $row): bool => $row['site_url'] !== $url || ($resource !== null && $row['resource'] !== $resource)));
        }

        $removed        = $before - count($this->rows);
        $this->deleted += $removed;

        return $removed;
    }

    /** @return list<array<string, mixed>> */
    private function select(string $query): array
    {
        $url      = $this->match("/site_url = '([^']*)'/", $query);
        $resource = $this->match("/resource = '([^']*)'/", $query);
        $id       = $this->match('/id = (\d+)/', $query);

        $rows = array_filter($this->rows, static fn(array $row): bool => $row['site_url'] === $url
            && ($resource === null || $row['resource'] === $resource)
            && ($id === null || Narrow::string($row['id']) === $id));
        // Rows come in insertion order, like a table read by its primary key, unless the query sorts them.
        if (str_contains($query, 'ORDER BY id DESC')) {
            $rows = array_reverse($rows);
        }

        return array_values($rows);
    }

    private function match(string $pattern, string $query): ?string
    {
        return preg_match($pattern, $query, $m) === 1 ? $m[1] : null;
    }
}
