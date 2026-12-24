<?php

declare(strict_types=1);

namespace Loopress\SiteReport;

use Loopress\Logs\ProfileLog;
use Loopress\Shared\Narrow;

/**
 * The errors of the profile logs, summed by UTC hour, as POST /performance-reports takes them:
 * type, relative file, line, label and count, never a message (the logs hold none).
 *
 * A request can be in both logs: the sample log only counts the lines that are in it alone.
 */
final class ErrorHours
{
    public const int HOUR = 3600;

    public const int MAX_ERRORS_PER_HOUR = 20;

    // The api's own rules (RecordPerformanceReportDto): one entry it refuses refuses the report.
    private const string TYPE = '/^(?:\\\\?[A-Za-z_\x{80}-\x{ffff}][\w\x{80}-\x{ffff}]*(?:\\\\[A-Za-z_\x{80}-\x{ffff}][\w\x{80}-\x{ffff}]*)*(?:@anonymous)?|(?:Fatal|Core|Compile|Recoverable) error)$/u';

    private const string FILE = '/^(?![\/\\\\]|[A-Za-z][\w+.\-]*:)(?!(?:.*[\/\\\\])?\.\.(?:[\/\\\\]|$))\P{Cc}+$/u';

    // PHP's other names for an error that stopped the request, which the api does not take.
    private const array TYPES = ['Parse error' => 'Compile error', 'User error' => 'Fatal error'];

    /**
     * The first hour the logs still hold in full. Once a log has rotated, what came before the
     * oldest line of its previous file is gone. 0 when neither has: nothing was dropped.
     */
    public static function firstCompleteHour(): int
    {
        $horizon = 0;
        foreach ([ProfileLog::logPath(), ProfileLog::samplePath()] as $path) {
            $previous = self::previous($path);
            if (!is_file($previous)) {
                continue;
            }
            $time = ProfileLog::firstLineTime($previous);
            if ($time !== null) {
                $horizon = max($horizon, $time);
            }
        }

        return (int) ceil($horizon / self::HOUR) * self::HOUR;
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
     *
     * @return list<array{hour: string, errors: list<array<string, mixed>>}>
     */
    public static function between(int $from, int $to): array
    {
        /** @var array<int, array<string, array{type: string, file: string, line: int|null, label: string|null, count: int, firstAt: int, lastAt: int}>> $hours */
        $hours = [];
        foreach ([ProfileLog::logPath() => false, ProfileLog::samplePath() => true] as $path => $sample) {
            foreach ([self::previous($path), $path] as $file) {
                foreach (self::records($file) as $record) {
                    $time = strtotime(Narrow::string($record['time'] ?? ''));
                    if ($time === false || $time < $from || $time >= $to || ($sample && ($record['reasons'] ?? null) !== ['sample'])) {
                        continue;
                    }
                    $hour = $time - $time % self::HOUR;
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
            $report[] = [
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
     * The lines that have errors, one at a time: a log is never loaded whole.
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
            $line = (string) fgets($file);
            if (!str_contains($line, '"errors":')) {
                continue;
            }
            $record = json_decode($line, true);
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
