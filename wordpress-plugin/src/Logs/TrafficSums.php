<?php

declare(strict_types=1);

namespace Loopress\Logs;

use Loopress\Shared\Narrow;

/**
 * The traffic and the costly code of a set of profile log lines, as POST /performance-reports takes
 * them for one hour.
 *
 * Sampled lines, a fair slice of all the requests, give the estimates: each stands for
 * 1 / sampleRate requests. Lines logged as slow or failed give the exact counts and the code.
 *
 * Nothing a visitor typed gets out: an endpoint is named only when its line says its route or
 * action was registered (RequestLog), never from its path, and pages have no name.
 */
final class TrafficSums
{
    public const int MAX_ENDPOINTS = 50;

    public const int MAX_CODE = 20;

    // Upper bounds in ms of all the duration buckets but the last, which takes what is above.
    private const array BOUNDS = [25.0, 50.0, 100.0, 200.0, 400.0, 800.0, 1600.0, 3200.0, 6400.0];

    private const array KINDS = ['rest', 'ajax', 'page', 'cron'];

    // REQUEST_METHOD is whatever the visitor sent: only these are repeated.
    private const array METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

    /** @var array<string, array{kind: string|null, method: string|null, name: string|null, sampled: int, requests: float, queries: float, buckets: list<float>, slow: int, failed: int}> */
    private array $endpoints = [];

    /** @var array<string, array{label: string, count: int, selfMs: float, queries: int, interrupted: int}> */
    private array $code = [];

    /**
     * @param array<array-key, mixed> $record a line of profile-sample.php with $sample, else of profile.php
     */
    public function add(array $record, bool $sample): void
    {
        $reasons = $record['reasons'] ?? null;
        $reasons = is_array($reasons) ? $reasons : [];
        $slow    = in_array('slow', $reasons, true);
        $failed  = in_array('error', $reasons, true);
        // A line of profile.php logged only for its error is neither: it counts for nothing here.
        if (!$sample && !$slow && !$failed) {
            return;
        }
        if (!$sample) {
            $this->addCode($record['code'] ?? null);
        }

        $kind = Narrow::string($record['kind'] ?? '');
        $ms   = $record['ms'] ?? null;
        if (!in_array($kind, self::KINDS, true) || (!is_int($ms) && !is_float($ms))) {
            return;
        }
        $ms     = (float) $ms;
        $method = Narrow::string($record['method'] ?? '');
        $method = $kind !== 'cron' && in_array($method, self::METHODS, true) ? $method : null;
        $name   = self::name($kind, $record);
        $key    = implode("\n", [$kind, $method ?? '', $name ?? '']);
        $row    = $this->endpoints[$key] ?? self::emptyEndpoint($kind, $method, $name);

        if ($sample) {
            $rate   = $record['sampleRate'] ?? null;
            $weight = (is_int($rate) || is_float($rate)) && $rate > 0 ? 1.0 / (float) $rate : 1.0;
            $bucket = 0;
            $bounds = count(self::BOUNDS);
            while ($bucket < $bounds && $ms > self::BOUNDS[$bucket]) {
                ++$bucket;
            }
            ++$row['sampled'];
            $row['requests'] += $weight;
            $row['queries']  += $weight * (float) Narrow::int($record['queries'] ?? 0);
            $row['buckets']   = array_map(static fn(float $count, int $i): float => $i === $bucket ? $count + $weight : $count, $row['buckets'], array_keys($row['buckets']));
        } else {
            $row['slow']   += $slow ? 1 : 0;
            $row['failed'] += $failed ? 1 : 0;
        }
        $this->endpoints[$key] = $row;
    }

    /**
     * Most SQL queries first. Past MAX_ENDPOINTS, the rest is one row named `other`.
     *
     * @return list<array{kind: string|null, method: string|null, name: string|null, sampled: int, requests: int, queries: int, buckets: list<int>, slow: int, failed: int}>
     */
    public function endpoints(): array
    {
        $rows = array_values($this->endpoints);
        usort($rows, static fn(array $a, array $b): int => [$b['queries'], $b['slow'] + $b['failed'], $b['requests']] <=> [$a['queries'], $a['slow'] + $a['failed'], $a['requests']]);

        $rest = array_slice($rows, self::MAX_ENDPOINTS);
        $rows = array_slice($rows, 0, self::MAX_ENDPOINTS);
        if ($rest !== []) {
            $other = self::emptyEndpoint(null, null, 'other');
            foreach ($rest as $row) {
                $other['sampled']  += $row['sampled'];
                $other['requests'] += $row['requests'];
                $other['queries']  += $row['queries'];
                $other['slow']     += $row['slow'];
                $other['failed']   += $row['failed'];
                $other['buckets']   = array_map(static fn(float $a, float $b): float => $a + $b, $other['buckets'], $row['buckets']);
            }
            $rows[] = $other;
        }

        return array_map(static fn(array $row): array => [
            'kind'     => $row['kind'],
            'method'   => $row['method'],
            'name'     => $row['name'],
            'sampled'  => $row['sampled'],
            'requests' => (int) round($row['requests']),
            'queries'  => (int) round($row['queries']),
            'buckets'  => array_map(static fn(float $count): int => (int) round($count), $row['buckets']),
            'slow'     => $row['slow'],
            'failed'   => $row['failed'],
        ], $rows);
    }

    /**
     * Most time first. Past MAX_CODE, the rest is one row labelled `other`.
     *
     * @return list<array{label: string, count: int, selfMs: int, queries: int, interrupted: int}>
     */
    public function code(): array
    {
        $rows = array_values($this->code);
        usort($rows, static fn(array $a, array $b): int => $b['selfMs'] <=> $a['selfMs']);

        $rest = array_slice($rows, self::MAX_CODE);
        $rows = array_slice($rows, 0, self::MAX_CODE);
        if ($rest !== []) {
            $rows[] = [
                'label'       => 'other',
                'count'       => array_sum(array_column($rest, 'count')),
                'selfMs'      => array_sum(array_column($rest, 'selfMs')),
                'queries'     => array_sum(array_column($rest, 'queries')),
                'interrupted' => array_sum(array_column($rest, 'interrupted')),
            ];
        }

        return array_map(static fn(array $row): array => [
            'label'       => $row['label'],
            'count'       => $row['count'],
            'selfMs'      => (int) round((float) $row['selfMs']),
            'queries'     => $row['queries'],
            'interrupted' => $row['interrupted'],
        ], $rows);
    }

    private function addCode(mixed $entries): void
    {
        foreach (is_array($entries) ? $entries : [] as $entry) {
            $entry = Narrow::map($entry);
            $label = mb_substr((string) preg_replace('/\p{Cc}/u', '', Narrow::string($entry['label'] ?? '')), 0, 191);
            if ($label === '') {
                continue;
            }
            $selfMs = $entry['selfMs'] ?? null;
            $row    = $this->code[$label] ?? ['label' => $label, 'count' => 0, 'selfMs' => 0.0, 'queries' => 0, 'interrupted' => 0];

            ++$row['count'];
            $row['selfMs']      += is_int($selfMs) || is_float($selfMs) ? (float) $selfMs : 0.0;
            $row['queries']     += Narrow::int($entry['selfQueries'] ?? 0);
            $row['interrupted'] += ($entry['interrupted'] ?? false) === true ? 1 : 0;
            $this->code[$label]  = $row;
        }
    }

    /** @param array<array-key, mixed> $record */
    private static function name(string $kind, array $record): ?string
    {
        if ($kind !== 'rest' && $kind !== 'ajax') {
            return null;
        }
        $name = Narrow::string($record[$kind === 'rest' ? 'route' : 'action'] ?? '');
        // The api refuses a URL as a name, and a route's pattern can hold `://`.
        $name = mb_substr((string) preg_replace('/\p{Cc}/u', '', str_replace('://', ':/', $name)), 0, 500);

        return ($record['registered'] ?? false) === true && $name !== '' ? $name : 'unmatched';
    }

    /** @return array{kind: string|null, method: string|null, name: string|null, sampled: int, requests: float, queries: float, buckets: list<float>, slow: int, failed: int} */
    private static function emptyEndpoint(?string $kind, ?string $method, ?string $name): array
    {
        return ['kind' => $kind, 'method' => $method, 'name' => $name, 'sampled' => 0, 'requests' => 0.0, 'queries' => 0.0, 'buckets' => array_fill(0, count(self::BOUNDS) + 1, 0.0), 'slow' => 0, 'failed' => 0];
    }
}
