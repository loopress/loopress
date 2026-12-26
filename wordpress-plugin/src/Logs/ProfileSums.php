<?php

declare(strict_types=1);

namespace Loopress\Logs;

use Loopress\Shared\LogRedactor;
use Loopress\Shared\Narrow;

/**
 * The sums behind GET loopress/v1/performance, read by the Performance tab and `lps performance`,
 * fed one profile log line at a time: the lines of profile.php first, then those of
 * profile-sample.php.
 *
 * Slow and failed requests are summed up per endpoint and per piece of the site's code. Sampled
 * ones, a fair slice of all the traffic, give its volume and median time. TrafficSums is another
 * reading of the same lines, for the hourly report: it lets nothing a visitor typed out, so it
 * can't name what these tables are about.
 */
final class ProfileSums
{
    public const int MAX_ROWS = 50;

    /** @var array<string, array{key: string, count: int, totalMs: float, maxMs: float, queries: int, slow: int, failed: int, interrupted: int, maxMemoryMb: float, httpCalls: int, httpMs: float}> */
    private array $endpoints = [];

    /** @var array<string, array{key: string, count: int, totalMs: float, maxMs: float, queries: int, slow: int, failed: int, interrupted: int, maxMemoryMb: float, httpCalls: int, httpMs: float}> */
    private array $code = [];

    /** @var array<string, array{key: string, endpoint: string, query: string, requests: int, count: int, timed: int, ms: float, caller: string|null}> */
    private array $queries = [];

    /** @var array<string, array{host: string, calls: int, ms: float}> */
    private array $hosts = [];

    /** @var array<string, array{type: string, file: string, line: int|null, label: string|null, count: int, key: string, last: int|null}> */
    private array $errors = [];

    /** @var array<string, list<array{float, float, int}>> per endpoint: ms, weight and queries of each sampled request */
    private array $sampled = [];

    /** @var array{slow: array{from: int, to: int}|null, sampled: array{from: int, to: int}|null} milliseconds */
    private array $periods = ['slow' => null, 'sampled' => null];

    /** @var array<string, true> the lines of profile.php, to count a request written to both logs once */
    private array $seen = [];

    /** @var array<string, string> the label of each code row before redaction, which names its file */
    private array $labels = [];

    /** @var array<string, string> */
    private array $redacted = [];

    private int $hidden = 0;

    /**
     * @param int|null $since    seconds: older requests, and undated ones, are left out
     * @param string   $endpoint keeps the requests whose endpoint holds this text, case ignored
     * @param bool     $loopress keeps the requests to the plugin's own API
     */
    public function __construct(
        private readonly LogRedactor $redactor,
        private readonly ?int $since = null,
        private readonly string $endpoint = '',
        private readonly bool $loopress = false,
    ) {}

    // Anything else in the file (the guard line, a line cut by a rotation) is skipped.
    public function add(string $line, bool $sample): void
    {
        $line   = rtrim($line, "\r\n");
        $record = json_decode($line, true);
        if (!is_array($record)) {
            return;
        }
        $ms = self::number($record['ms'] ?? null);
        if ($ms === null) {
            return;
        }

        $hash      = hash('xxh3', $line);
        $duplicate = $sample && isset($this->seen[$hash]);
        if (!$sample) {
            $this->seen[$hash] = true;
        }

        $at   = strtotime(Narrow::string($record['time'] ?? ''));
        $time = $at === false ? null : $at * 1000;
        if ($this->since !== null && ($at === false || $at < $this->since)) {
            return;
        }

        $endpoint = $this->endpointOf($record);
        if ($this->endpoint !== '' && mb_stripos($endpoint, $this->endpoint) === false) {
            return;
        }

        $reasons = $record['reasons'] ?? null;
        $reasons = is_array($reasons) ? $reasons : [];
        $slow    = in_array('slow', $reasons, true);
        $failed  = in_array('error', $reasons, true);
        // By route, not URL: the same in a subdirectory or with plain permalinks.
        $site = $this->loopress || !str_starts_with(Narrow::string($record['route'] ?? ''), '/loopress/');

        // Never filtered: a hook that throws on every request can have its line on one of Loopress's own.
        if (!$duplicate) {
            $this->addErrors($record, $time);
        }
        if (!$site) {
            $this->hidden += $duplicate ? 0 : 1;

            return;
        }

        if (!$duplicate) {
            $this->addQueries($record, $endpoint);
            $this->addHosts($record);
        }

        if ($sample) {
            $this->addPeriod('sampled', $time);
            $rate = self::number($record['sampleRate'] ?? null);
            if (in_array('sample', $reasons, true) && $rate !== null) {
                $this->sampled[$endpoint][] = [$ms, $rate > 0 ? 1.0 / $rate : 1.0, Narrow::int($record['queries'] ?? 0)];
            }
        } elseif ($slow || $failed) {
            $this->addPeriod('slow', $time);
            $this->addTotals($record, $endpoint, $ms, $slow, $failed);
        }
    }

    /** @return array<string, mixed> */
    public function result(): array
    {
        $endpoints = array_values($this->endpoints);
        usort($endpoints, static fn(array $a, array $b): int => $b['totalMs'] <=> $a['totalMs']);
        $code = array_values($this->code);
        usort($code, static fn(array $a, array $b): int => $b['totalMs'] <=> $a['totalMs']);
        $queries = array_values($this->queries);
        usort($queries, static fn(array $a, array $b): int => [$b['ms'], $b['count']] <=> [$a['ms'], $a['count']]);
        $hosts = array_values($this->hosts);
        usort($hosts, static fn(array $a, array $b): int => $b['ms'] <=> $a['ms']);
        $errors = array_values($this->errors);
        usort($errors, static fn(array $a, array $b): int => ($b['last'] ?? 0) <=> ($a['last'] ?? 0));

        return [
            'periods'   => $this->periods,
            'hidden'    => $this->hidden,
            'endpoints' => array_slice($endpoints, 0, self::MAX_ROWS),
            'code'      => array_map(fn(array $row): array => $row + $this->redactedLocation($this->labels[$row['key']] ?? $row['key']), array_slice($code, 0, self::MAX_ROWS)),
            'traffic'   => array_slice($this->traffic(), 0, self::MAX_ROWS),
            'queries'   => array_slice($queries, 0, self::MAX_ROWS),
            'hosts'     => array_slice($hosts, 0, self::MAX_ROWS),
            'errors'    => array_slice($errors, 0, self::MAX_ROWS),
        ];
    }

    // Heaviest on the database first: a cheap endpoint called all the time can cost it more than a
    // slow one nobody opens.
    /** @return list<array{key: string, sampled: int, estimated: int, medianMs: float, queries: int, estimatedQueries: int, queryShare: float}> */
    private function traffic(): array
    {
        $rows = [];
        foreach ($this->sampled as $key => $requests) {
            usort($requests, static fn(array $a, array $b): int => $a[0] <=> $b[0]);
            $estimated = 0.0;
            $queries   = 0.0;
            foreach ($requests as [, $weight, $count]) {
                $estimated += $weight;
                $queries   += $weight * (float) $count;
            }

            $seen   = 0.0;
            $median = 0.0;
            foreach ($requests as [$ms, $weight]) {
                $seen += $weight;
                if ($seen > $estimated / 2.0) {
                    $median = $ms;
                    break;
                }
            }

            $rows[] = [
                'key'              => (string) $key,
                'sampled'          => count($requests),
                'estimated'        => (int) round($estimated),
                'medianMs'         => $median,
                'queries'          => (int) round($queries / $estimated),
                'estimatedQueries' => (int) round($queries),
                'queryShare'       => 0.0,
            ];
        }

        $all  = array_sum(array_column($rows, 'estimatedQueries'));
        $rows = array_map(static fn(array $row): array => ['queryShare' => $all > 0 ? $row['estimatedQueries'] / $all : 0.0] + $row, $rows);
        usort($rows, static fn(array $a, array $b): int => [$b['estimatedQueries'], $b['estimated']] <=> [$a['estimatedQueries'], $a['estimated']]);

        return $rows;
    }

    /**
     * A REST request goes by its registered route, so /items/12 and /items/13 are one row.
     * admin-ajax.php serves every ajax action of every plugin from one URL: its action tells them
     * apart.
     *
     * @param array<array-key, mixed> $record
     */
    private function endpointOf(array $record): string
    {
        $kind = Narrow::string($record['kind'] ?? '?');
        if ($kind === 'ajax') {
            return 'ajax ' . $this->redact(Narrow::string($record['action'] ?? '?'));
        }
        $path = is_string($record['route'] ?? null) ? $record['route'] : Narrow::string($record['uri'] ?? '');

        return $kind . ' ' . $this->redact(Narrow::string($record['method'] ?? '?')) . ' ' . $this->redact($path);
    }

    // As the logs, so nothing a visitor typed in a URL gives away a secret.
    private function redact(string $text): string
    {
        return $this->redacted[$text] ??= $this->redactor->redact($text);
    }

    private function addPeriod(string $log, ?int $time): void
    {
        if ($time === null || ($log !== 'slow' && $log !== 'sampled')) {
            return;
        }
        $period              = $this->periods[$log] ?? ['from' => $time, 'to' => $time];
        $this->periods[$log] = ['from' => min($period['from'], $time), 'to' => max($period['to'], $time)];
    }

    /** @param array<array-key, mixed> $record */
    private function addTotals(array $record, string $endpoint, float $ms, bool $slow, bool $failed): void
    {
        $http = Narrow::map($record['http'] ?? null);
        $row  = self::counted($this->endpoints[$endpoint] ?? self::emptyTotal($endpoint), $ms, Narrow::int($record['queries'] ?? 0), $slow, $failed);

        // Only a whole request has these: a piece of code has none of its own.
        $row['maxMemoryMb'] = max($row['maxMemoryMb'], self::number($record['memoryMb'] ?? null) ?? 0.0);
        $row['httpCalls']  += Narrow::int($http['calls'] ?? 0);
        $row['httpMs']     += self::number($http['ms'] ?? null) ?? 0.0;
        $this->endpoints[$endpoint] = $row;

        foreach (self::rows($record['code'] ?? null) as $entry) {
            $raw   = Narrow::string($entry['label'] ?? '?');
            $label = $this->redact($raw);
            $this->labels[$label] ??= $raw;
            $total = self::counted($this->code[$label] ?? self::emptyTotal($label), self::number($entry['selfMs'] ?? null) ?? 0.0, Narrow::int($entry['selfQueries'] ?? 0), $slow, $failed);
            $total['interrupted'] += ($entry['interrupted'] ?? false) === true ? 1 : 0;
            $this->code[$label]    = $total;
        }
    }

    /**
     * ms and caller only come from requests logged in debug mode, timed counts the runs behind ms.
     *
     * @param array<array-key, mixed> $record
     */
    private function addQueries(array $record, string $endpoint): void
    {
        foreach (self::rows($record['sql'] ?? null) as $sql) {
            $query = $this->redact(Narrow::string($sql['query'] ?? '?'));
            $key   = $endpoint . "\n" . $query;
            $row   = $this->queries[$key] ?? ['key' => $key, 'endpoint' => $endpoint, 'query' => $query, 'requests' => 0, 'count' => 0, 'timed' => 0, 'ms' => 0.0, 'caller' => null];
            $count = Narrow::int($sql['count'] ?? 0);
            $ms    = self::number($sql['ms'] ?? null);

            ++$row['requests'];
            $row['count'] += $count;
            if ($ms !== null) {
                $row['timed'] += $count;
                $row['ms']    += $ms;
            }
            if ($row['caller'] === null && is_string($sql['caller'] ?? null)) {
                $row['caller'] = $this->redact($sql['caller']);
            }
            $this->queries[$key] = $row;
        }
    }

    /** @param array<array-key, mixed> $record */
    private function addHosts(array $record): void
    {
        foreach (self::rows(Narrow::map($record['http'] ?? null)['hosts'] ?? null) as $entry) {
            $host = $this->redact(Narrow::string($entry['host'] ?? '?'));
            $row  = $this->hosts[$host] ?? ['host' => $host, 'calls' => 0, 'ms' => 0.0];

            $row['calls'] += Narrow::int($entry['calls'] ?? 0);
            $row['ms']    += self::number($entry['ms'] ?? null) ?? 0.0;
            $this->hosts[$host] = $row;
        }
    }

    // The same error in the same code is one row. The counts are a minimum: a request logged only
    // for its error gets one line a minute per file.
    /** @param array<array-key, mixed> $record */
    private function addErrors(array $record, ?int $time): void
    {
        foreach (self::rows($record['errors'] ?? null) as $error) {
            $type  = $this->redact(Narrow::string($error['type'] ?? '?'));
            $file  = $this->redact(Narrow::string($error['file'] ?? '?'));
            $line  = is_int($error['line'] ?? null) ? $error['line'] : null;
            $label = is_string($error['label'] ?? null) ? $this->redact($error['label']) : null;
            $key   = implode("\n", [$type, $file, $line ?? '', $label ?? '']);
            $row   = $this->errors[$key] ?? ['type' => $type, 'file' => $file, 'line' => $line, 'label' => $label, 'count' => 0, 'key' => $key, 'last' => null];

            $row['count'] += is_int($error['count'] ?? null) ? $error['count'] : 1;
            if ($time !== null) {
                $row['last'] = max($row['last'] ?? 0, $time);
            }
            $this->errors[$key] = $row;
        }
    }

    /** @return array{file: string|null, line: int|null} */
    private function redactedLocation(string $label): array
    {
        $location = self::location($label);
        if ($location['file'] !== null) {
            $location['file'] = $this->redact($location['file']);
        }

        return $location;
    }

    /**
     * The file behind a code label, relative to wp-content/loopress/, when it names one: a hook's
     * label holds it, a route's holds the class the loader has already loaded.
     *
     * @return array{file: string|null, line: int|null}
     */
    private static function location(string $label): array
    {
        if (preg_match('~^(?:action|filter|cron) (.+\.php)::~', $label, $hook) === 1) {
            return ['file' => 'hooks/' . $hook[1], 'line' => null];
        }

        $none = ['file' => null, 'line' => null];
        if (preg_match('~^(?:route|permission) ([\w\\\\]+)::(\w+)$~', $label, $route) !== 1) {
            return $none;
        }
        [, $class, $name] = $route + ['', '', ''];
        // Never autoloads: the route classes are loaded with the REST API this request came through.
        if (!class_exists($class, false) || !method_exists($class, $name)) {
            return $none;
        }

        $method = new \ReflectionMethod($class, $name);
        $file   = (string) $method->getFileName();
        $root   = WP_CONTENT_DIR . '/loopress/';
        foreach ([$root, (string) realpath($root) . '/'] as $prefix) {
            if (str_starts_with($file, $prefix)) {
                return ['file' => substr($file, strlen($prefix)), 'line' => (int) $method->getStartLine()];
            }
        }

        return $none;
    }

    /** @return array{key: string, count: int, totalMs: float, maxMs: float, queries: int, slow: int, failed: int, interrupted: int, maxMemoryMb: float, httpCalls: int, httpMs: float} */
    private static function emptyTotal(string $key): array
    {
        return ['key' => $key, 'count' => 0, 'totalMs' => 0.0, 'maxMs' => 0.0, 'queries' => 0, 'slow' => 0, 'failed' => 0, 'interrupted' => 0, 'maxMemoryMb' => 0.0, 'httpCalls' => 0, 'httpMs' => 0.0];
    }

    /**
     * @param array{key: string, count: int, totalMs: float, maxMs: float, queries: int, slow: int, failed: int, interrupted: int, maxMemoryMb: float, httpCalls: int, httpMs: float} $row
     *
     * @return array{key: string, count: int, totalMs: float, maxMs: float, queries: int, slow: int, failed: int, interrupted: int, maxMemoryMb: float, httpCalls: int, httpMs: float}
     */
    private static function counted(array $row, float $ms, int $queries, bool $slow, bool $failed): array
    {
        ++$row['count'];
        $row['totalMs'] += $ms;
        $row['maxMs']    = max($row['maxMs'], $ms);
        $row['queries'] += $queries;
        $row['slow']    += $slow ? 1 : 0;
        $row['failed']  += $failed ? 1 : 0;

        return $row;
    }

    /** @return list<array<array-key, mixed>> */
    private static function rows(mixed $value): array
    {
        return is_array($value) ? array_values(array_filter($value, is_array(...))) : [];
    }

    private static function number(mixed $value): ?float
    {
        return is_int($value) || is_float($value) ? (float) $value : null;
    }
}
