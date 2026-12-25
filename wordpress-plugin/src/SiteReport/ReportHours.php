<?php

declare(strict_types=1);

namespace Loopress\SiteReport;

use Loopress\Logs\ProfileLog;
use Loopress\Logs\RequestLog;
use Loopress\Logs\TrafficSums;
use Loopress\Shared\Narrow;

/**
 * The profile logs summed by UTC hour, as POST /performance-reports takes them: the errors (type,
 * relative file, line, label and count, never a message, the logs hold none), then the traffic and
 * the costly code (Logs\TrafficSums).
 *
 * A request can be in both logs: its errors are counted once.
 */
final class ReportHours
{
    public const int HOUR = 3600;

    public const int MAX_ERRORS_PER_HOUR = 20;

    // The api's own rules (RecordPerformanceReportDto): one entry it refuses refuses the report.
    private const string TYPE = '/^(?:\\\\?[A-Za-z_\x{80}-\x{ffff}][\w\x{80}-\x{ffff}]*(?:\\\\[A-Za-z_\x{80}-\x{ffff}][\w\x{80}-\x{ffff}]*)*(?:@anonymous)?|(?:Fatal|Core|Compile|Recoverable) error)$/u';

    private const string FILE = '/^(?![\/\\\\]|[A-Za-z][\w+.\-]*:)(?!(?:.*[\/\\\\])?\.\.(?:[\/\\\\]|$))\P{Cc}+$/u';

    // PHP's other names for an error that stopped the request, which the api does not take.
    private const array TYPES = ['Parse error' => 'Compile error', 'User error' => 'Fatal error'];

    /**
     * The first hour a log still holds in full. Once it has rotated, what came before the oldest
     * line of its previous file is gone. 0 when it has not: nothing was dropped.
     */
    public static function firstCompleteHour(string $path): int
    {
        $previous = self::previous($path);
        $time     = is_file($previous) ? ProfileLog::firstLineTime($previous) : null;

        return (int) ceil(($time ?? 0) / self::HOUR) * self::HOUR;
    }

    /** The hour of the oldest line either log holds, null when they hold none. */
    public static function oldestHour(): ?int
    {
        $times = [];
        foreach ([ProfileLog::logPath(), ProfileLog::samplePath()] as $path) {
            foreach ([self::previous($path), $path] as $file) {
                $time = is_file($file) ? ProfileLog::firstLineTime($file) : null;
                if ($time !== null) {
                    $times[] = $time;
                }
            }
        }

        return $times === [] ? null : min($times) - min($times) % self::HOUR;
    }

    /** Changes when a log rotates: its previous file is then another file. */
    public static function rotationStamp(): string
    {
        $stamp = '';
        foreach ([ProfileLog::logPath(), ProfileLog::samplePath()] as $path) {
            $previous = self::previous($path);
            clearstatcache(true, $previous);
            $stamp .= (is_file($previous) ? (string) fileinode($previous) : '') . '|';
        }

        return $stamp;
    }

    /**
     * Every hour of [$from, $to), oldest first, without errors too: that says the site was watched.
     * $from is an hour profile.php holds in full. `endpoints` is left out of one the sample log no
     * longer holds in full, and of all of them with sampling turned off: no request is counted then,
     * which is not zero requests.
     *
     * @return list<array{hour: string, errors: list<array<string, mixed>>, thresholdMs?: float, endpoints?: list<array<string, mixed>>, code: list<array<string, mixed>>}>
     */
    public static function between(int $from, int $to): array
    {
        $sampleFrom = RequestLog::sampleSetting() === 0.0 ? PHP_INT_MAX : self::firstCompleteHour(ProfileLog::samplePath());
        $threshold  = RequestLog::thresholdMs();
        /** @var array<int, TrafficSums> $traffic */
        $traffic = [];
        /** @var array<int, array<string, array{type: string, file: string, line: int|null, label: string|null, count: int, firstAt: int, lastAt: int}>> $hours */
        $hours = [];
        foreach ([ProfileLog::logPath() => false, ProfileLog::samplePath() => true] as $path => $sample) {
            foreach ([self::previous($path), $path] as $file) {
                foreach (self::records($file) as $record) {
                    $time = strtotime(Narrow::string($record['time'] ?? ''));
                    if ($time === false || $time < $from || $time >= $to) {
                        continue;
                    }
                    $hour = $time - $time % self::HOUR;
                    if (!$sample || $hour >= $sampleFrom) {
                        ($traffic[$hour] ??= new TrafficSums())->add($record, $sample);
                    }
                    // A line in both logs: its errors are read from profile.php.
                    if ($sample && ($record['reasons'] ?? null) !== ['sample']) {
                        continue;
                    }
                    $errors = $record['errors'] ?? null;
                    foreach (is_array($errors) ? $errors : [] as $error) {
                        $entry = self::entry(Narrow::map($error));
                        if ($entry === null) {
                            continue;
                        }
                        $key   = implode("\n", [$entry['type'], $entry['file'], $entry['line'] ?? '', $entry['label'] ?? '']);
                        $known = $hours[$hour][$key] ?? null;
                        $hours[$hour][$key] = [
                            'type'    => $entry['type'],
                            'file'    => $entry['file'],
                            'line'    => $entry['line'],
                            'label'   => $entry['label'],
                            'count'   => $entry['count'] + ($known['count'] ?? 0),
                            'firstAt' => min($time, $known['firstAt'] ?? $time),
                            'lastAt'  => max($time, $known['lastAt'] ?? $time),
                        ];
                    }
                }
            }
        }

        $report = [];
        for ($hour = $from; $hour < $to; $hour += self::HOUR) {
            $errors = array_values($hours[$hour] ?? []);
            // Over the cap: the site's own code first (it has a line), then the most frequent.
            usort($errors, static fn(array $a, array $b): int => [$b['line'] !== null, $b['count']] <=> [$a['line'] !== null, $a['count']]);
            $sums  = $traffic[$hour] ?? new TrafficSums();
            $entry = [
                'hour'   => self::date($hour),
                'errors' => array_map(static fn(array $error): array => array_filter([
                    'type'    => $error['type'],
                    'file'    => $error['file'],
                    'line'    => $error['line'],
                    'label'   => $error['label'],
                    'count'   => $error['count'],
                    'firstAt' => self::date($error['firstAt']),
                    'lastAt'  => self::date($error['lastAt']),
                ], static fn(mixed $value): bool => $value !== null), array_slice($errors, 0, self::MAX_ERRORS_PER_HOUR)),
            ];
            if ($threshold !== null) {
                $entry['thresholdMs'] = $threshold;
            }
            if ($hour >= $sampleFrom) {
                $entry['endpoints'] = $sums->endpoints();
            }
            $entry['code'] = $sums->code();
            $report[]      = $entry;
        }

        return $report;
    }

    /**
     * @param array<array-key, mixed> $error
     * @return array{type: string, file: string, line: int|null, label: string|null, count: int}|null
     */
    private static function entry(array $error): ?array
    {
        $type  = Narrow::string($error['type'] ?? '');
        $type  = self::TYPES[$type] ?? $type;
        $file  = Narrow::string($error['file'] ?? '');
        $count = Narrow::int($error['count'] ?? 0);
        if ($count < 1 || mb_strlen($type) > 191 || mb_strlen($file) > 255 || preg_match(self::TYPE, $type) !== 1 || preg_match(self::FILE, $file) !== 1) {
            return null;
        }
        $line  = $error['line'] ?? null;
        $label = mb_substr((string) preg_replace('/\p{Cc}/u', '', Narrow::string($error['label'] ?? '')), 0, 191);

        return [
            'type'  => $type,
            'file'  => $file,
            'line'  => is_int($line) && $line >= 0 && $line <= 10_000_000 ? $line : null,
            'label' => $label !== '' ? $label : null,
            'count' => $count,
        ];
    }

    /**
     * The lines of one log file, one at a time: a log is never loaded whole.
     *
     * @return \Generator<int, array<array-key, mixed>>
     */
    private static function records(string $path): \Generator
    {
        $file = is_file($path) ? @fopen($path, 'r') : false; // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fopen, WordPress.PHP.NoSilencedErrors.Discouraged -- read line by line, which WP_Filesystem cannot; a log rotated meanwhile is skipped
        if ($file === false) {
            return;
        }

        while (!feof($file)) {
            $record = json_decode((string) fgets($file), true);
            if (is_array($record)) {
                yield $record;
            }
        }
        fclose($file); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fclose -- pairs the fopen() above
    }

    private static function previous(string $path): string
    {
        return substr($path, 0, -4) . '.1.php';
    }

    private static function date(int $time): string
    {
        return gmdate('Y-m-d\\TH:i:s\\Z', $time);
    }
}
