<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\SiteReport;

use Brain\Monkey\Functions;
use Loopress\Logs\ProfileLog;
use Loopress\Logs\RequestLog;
use Loopress\Pushes\PushLog;
use Loopress\SiteReport\ErrorReporter;
use Loopress\SiteReport\SiteToken;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Tests\Unit\DigsIntoArrays;
use PHPUnit\Framework\Attributes\DataProvider;

final class ErrorReporterTest extends BrainMonkeyTestCase
{
    use DigsIntoArrays;

    private const string TOKEN = 'lps_site_0123456789abcdef0123456789abcdef';

    // Half past noon UTC on 24 December 2026.
    private const int NOW = 1798115400;

    private const int HOUR = 3600;

    /** @var array<string, mixed> */
    private array $options = [];

    /** @var list<array<array-key, mixed>> the bodies posted, decoded */
    private array $posted = [];

    /** @var list<int> the codes the api answers, 204 once they run out */
    private array $codes = [];

    private bool $multisite = false;

    protected function setUp(): void
    {
        parent::setUp();
        if (!defined('WP_CONTENT_DIR')) {
            define('WP_CONTENT_DIR', sys_get_temp_dir() . '/loopress-logs-test-' . getmypid());
        }
        if (!defined('HOUR_IN_SECONDS')) {
            define('HOUR_IN_SECONDS', self::HOUR);
        }
        $this->clearLogs();
        if (!is_dir(dirname(ProfileLog::logPath()))) {
            mkdir(dirname(ProfileLog::logPath()), 0o777, true);
        }

        // FORMAT_OPTION: nothing to send again after an update, except in the test about that.
        $this->options = [SiteToken::OPTION => self::TOKEN, ErrorReporter::FORMAT_OPTION => 3];
        Functions\when('get_option')->alias(fn(string $name, mixed $fallback = false): mixed => $this->options[$name] ?? $fallback);
        Functions\when('update_option')->alias(function (string $name, mixed $value): bool {
            $this->options[$name] = $value;

            return true;
        });
        Functions\when('delete_option')->alias(function (string $name): bool {
            unset($this->options[$name]);

            return true;
        });
        Functions\when('is_multisite')->alias(fn(): bool => $this->multisite);
        Functions\when('wp_cache_delete')->justReturn(true);
        Functions\when('home_url')->justReturn('https://example.com');
        Functions\when('wp_json_encode')->alias('json_encode');
        Functions\when('is_wp_error')->alias(static fn(mixed $value): bool => $value instanceof \WP_Error);
        Functions\when('wp_remote_post')->alias(function (string $url, array $args): array {
            $this->assertSame('https://api.loopress.dev/performance-reports', $url);
            $this->assertSame(5, $args['timeout']);
            $this->posted[] = (array) json_decode(is_string($args['body']) ? $args['body'] : '', true);

            return ['code' => array_shift($this->codes) ?? 204, 'body' => '{"expected":"https://prod.example.com"}'];
        });
        Functions\when('wp_remote_retrieve_response_code')->alias(static fn(array $response): mixed => $response['code']);
        Functions\when('wp_remote_retrieve_body')->alias(static fn(array $response): mixed => $response['body']);
    }

    protected function tearDown(): void
    {
        $this->clearLogs();
        parent::tearDown();
    }

    private function clearLogs(): void
    {
        foreach ([ProfileLog::logPath(), ProfileLog::samplePath()] as $path) {
            foreach ([$path, substr($path, 0, -4) . '.1.php'] as $file) {
                if (is_file($file)) {
                    unlink($file);
                }
            }
        }
    }

    /**
     * @param list<array<string, mixed>> $errors
     * @param list<string> $reasons
     */
    private function line(string $path, string $time, array $errors, array $reasons = ['exception']): void
    {
        $record = ['time' => $time, 'reasons' => $reasons, 'uri' => '/secret'] + ($errors === [] ? [] : ['errors' => $errors]);
        file_put_contents($path, (is_file($path) ? '' : ProfileLog::LOG_GUARD) . json_encode($record) . "\n", FILE_APPEND);
    }

    /** @return array<string, mixed> */
    private function error(string $type = 'TypeError', int $count = 1): array
    {
        return ['type' => $type, 'file' => 'api/catalog.php', 'line' => 42, 'label' => 'route Catalog::get', 'count' => $count];
    }

    private function lastSent(string $hour): void
    {
        $this->options[ErrorReporter::HOUR_OPTION] = strtotime($hour);
    }

    private function send(): void
    {
        (new ErrorReporter())->send(self::NOW);
    }

    /** @return list<array<array-key, mixed>> */
    private function hours(int $request = 0): array
    {
        $hours = $this->posted[$request]['hours'] ?? null;
        $this->assertIsArray($hours);

        return array_values(array_filter($hours, 'is_array'));
    }

    public function testSumsTheErrorsOfAnHourFromBothLogs(): void
    {
        $this->lastSent('2026-12-24T10:00:00Z');
        $this->line(ProfileLog::logPath(), '2026-12-24T11:05:00Z', [$this->error(count: 2), $this->error('Parse error')]);
        $this->line(ProfileLog::logPath(), '2026-12-24T11:50:00Z', [$this->error(count: 3)], ['exception', 'sample']);
        // The same request as the line above: counted once.
        $this->line(ProfileLog::samplePath(), '2026-12-24T11:50:00Z', [$this->error(count: 3)], ['exception', 'sample']);
        // Only in the sample: its error was throttled.
        $this->line(ProfileLog::samplePath(), '2026-12-24T11:20:00Z', [$this->error()], ['sample']);
        // The current hour is not over.
        $this->line(ProfileLog::logPath(), '2026-12-24T12:10:00Z', [$this->error()]);
        // Refused by the api, and it would refuse the whole report with them.
        $this->line(ProfileLog::logPath(), '2026-12-24T11:30:00Z', [['file' => '/var/www/a.php'] + $this->error(), $this->error('Oops: a@b.com')]);

        $this->send();

        self::assertCount(1, $this->posted);
        self::assertSame([
            [
                'hour'   => '2026-12-24T11:00:00Z',
                'errors' => [
                    ['type' => 'TypeError', 'file' => 'api/catalog.php', 'line' => 42, 'label' => 'route Catalog::get', 'count' => 6, 'firstAt' => '2026-12-24T11:05:00Z', 'lastAt' => '2026-12-24T11:50:00Z'],
                    ['type' => 'Compile error', 'file' => 'api/catalog.php', 'line' => 42, 'label' => 'route Catalog::get', 'count' => 1, 'firstAt' => '2026-12-24T11:05:00Z', 'lastAt' => '2026-12-24T11:05:00Z'],
                ],
                'thresholdMs' => 500,
                'endpoints'   => [],
                'code'        => [],
            ],
        ], $this->hours());
        self::assertStringNotContainsString('secret', (string) json_encode($this->posted));
        self::assertSame(strtotime('2026-12-24T11:00:00Z'), $this->options[ErrorReporter::HOUR_OPTION]);
    }

    public function testSendsEveryHourOfANightWithoutCron(): void
    {
        $this->lastSent('2026-12-23T20:00:00Z');

        $this->send();

        // 21:00 to 11:00, 15 hours, 12 per request, empty ones too.
        self::assertCount(2, $this->posted);
        self::assertCount(12, $this->hours(0));
        self::assertCount(3, $this->hours(1));
        self::assertSame('2026-12-23T21:00:00Z', self::at($this->hours(0), 0, 'hour'));
        self::assertSame('2026-12-24T11:00:00Z', self::at($this->hours(1), 2, 'hour'));
        self::assertSame([], self::at($this->hours(1), 2, 'errors'));
    }

    public function testSendsAtMostFourRequestsPerRun(): void
    {
        $this->lastSent('2026-12-20T00:00:00Z');

        $this->send();

        self::assertCount(4, $this->posted);
        self::assertSame(strtotime('2026-12-22T00:00:00Z'), $this->options[ErrorReporter::HOUR_OPTION]);
    }

    public function testSendsAgainWhatWasNotAccepted(): void
    {
        $this->lastSent('2026-12-24T10:00:00Z');
        $this->codes = [503];
        $this->send();
        self::assertSame(strtotime('2026-12-24T10:00:00Z'), $this->options[ErrorReporter::HOUR_OPTION]);
        self::assertArrayNotHasKey(ErrorReporter::PROBLEM_OPTION, $this->options);

        $this->send();

        self::assertSame($this->posted[0], $this->posted[1]);
        self::assertSame(strtotime('2026-12-24T11:00:00Z'), $this->options[ErrorReporter::HOUR_OPTION]);
    }

    public function testKeepsWhyAReportWasRefusedUntilOneGoesThrough(): void
    {
        $this->lastSent('2026-12-23T20:00:00Z');
        $this->codes = [409];

        $this->send();

        // The second chunk is not tried.
        self::assertCount(1, $this->posted);
        self::assertSame('The token belongs to https://prod.example.com, not to this site.', $this->options[ErrorReporter::PROBLEM_OPTION]);

        $this->send();

        self::assertArrayNotHasKey(ErrorReporter::PROBLEM_OPTION, $this->options);
    }

    public function testSkipsAnHourARotatedLogNoLongerHoldsInFull(): void
    {
        $this->lastSent('2026-12-24T08:00:00Z');
        $this->line(substr(ProfileLog::logPath(), 0, -4) . '.1.php', '2026-12-24T09:15:00Z', [$this->error()]);

        $this->send();

        self::assertSame(['2026-12-24T10:00:00Z', '2026-12-24T11:00:00Z'], array_column($this->hours(), 'hour'));
    }

    public function testSendsNothingWithoutATokenOnAMultisiteOrWithProfilingOff(): void
    {
        Functions\expect('wp_clear_scheduled_hook')->once()->with(ErrorReporter::CRON_HOOK);
        $this->lastSent('2026-12-24T08:00:00Z');
        $this->multisite = true;
        $this->send();

        $this->multisite = false;
        $this->options[RequestLog::THRESHOLD_OPTION] = RequestLog::OFF;
        $this->send();
        // The hours measured by nobody are not sent once profiling is back on.
        unset($this->options[RequestLog::THRESHOLD_OPTION]);
        $this->send();

        unset($this->options[SiteToken::OPTION]);
        $this->send();

        self::assertSame([], $this->posted);
        self::assertArrayNotHasKey(ErrorReporter::HOUR_OPTION, $this->options);
    }

    public function testStopsAndKeepsNothingWhenDisconnectedDuringARequest(): void
    {
        $this->lastSent('2026-12-23T20:00:00Z');
        Functions\when('wp_remote_post')->alias(function (): array {
            $this->posted[] = [];
            unset($this->options[SiteToken::OPTION], $this->options[ErrorReporter::HOUR_OPTION]);

            return ['code' => 204, 'body' => ''];
        });

        $this->send();

        self::assertCount(1, $this->posted);
        self::assertArrayNotHasKey(ErrorReporter::HOUR_OPTION, $this->options);
    }

    public function testSendsNothingWhenALogRotatesWhileItIsRead(): void
    {
        $this->lastSent('2026-12-24T10:00:00Z');
        $this->line(ProfileLog::logPath(), '2026-12-24T11:05:00Z', [$this->error()]);
        // The pushes are read after the logs, before the check.
        Functions\when('get_option')->alias(function (string $name, mixed $fallback = false): mixed {
            if ($name === PushLog::OPTION && is_file(ProfileLog::logPath())) {
                rename(ProfileLog::logPath(), substr(ProfileLog::logPath(), 0, -4) . '.1.php');
            }

            return $this->options[$name] ?? $fallback;
        });

        $this->send();

        self::assertSame([], $this->posted);
        self::assertSame(strtotime('2026-12-24T10:00:00Z'), $this->options[ErrorReporter::HOUR_OPTION]);
    }

    public function testSkipsTheHoursProfilingWasOff(): void
    {
        $this->lastSent('2026-12-24T08:00:00Z');
        $this->options[ErrorReporter::GAPS_OPTION] = [[strtotime('2026-12-24T10:00:00Z'), strtotime('2026-12-24T10:00:00Z')]];

        // The hour still waiting before the gap goes first, the one after it on the next run.
        $this->send();
        $this->send();

        self::assertSame(['2026-12-24T09:00:00Z'], array_column($this->hours(0), 'hour'));
        self::assertSame(['2026-12-24T11:00:00Z'], array_column($this->hours(1), 'hour'));
    }

    public function testRecordsWhenProfilingIsOffWithoutMovingTheLastHourSent(): void
    {
        $this->lastSent('2026-12-24T08:00:00Z');
        $before = time();

        ErrorReporter::thresholdChanged(500, RequestLog::OFF);
        ErrorReporter::thresholdChanged(RequestLog::OFF, 500);

        self::assertSame(strtotime('2026-12-24T08:00:00Z'), $this->options[ErrorReporter::HOUR_OPTION]);
        $hour = $before - $before % self::HOUR;
        self::assertGreaterThanOrEqual($hour, self::at($this->options[ErrorReporter::GAPS_OPTION], 0, 0));
        self::assertGreaterThanOrEqual($hour, self::at($this->options[ErrorReporter::GAPS_OPTION], 0, 1));
    }

    /** @return list<mixed> */
    private function gaps(): array
    {
        $gaps = $this->options[ErrorReporter::GAPS_OPTION] ?? null;
        self::assertIsArray($gaps);

        return array_values($gaps);
    }

    public function testClosingTheSameGapTwiceChangesNothing(): void
    {
        $this->lastSent('2026-12-24T08:00:00Z');
        $hour = time() - time() % self::HOUR;
        // Closed by the cron, in this hour or just before it turned, then by the option's hook.
        foreach ([$hour, $hour - self::HOUR] as $closed) {
            $gap = [$hour - 2 * self::HOUR, $closed];
            $this->options[ErrorReporter::GAPS_OPTION] = [$gap];

            ErrorReporter::thresholdChanged(RequestLog::OFF, 500);

            self::assertSame([$gap], $this->gaps());
        }
    }

    public function testAnUnknownPauseStartsAtTheEndOfTheLastGap(): void
    {
        $this->lastSent('2026-12-24T08:00:00Z');
        $hour = time() - time() % self::HOUR;
        $gap  = [$hour - 6 * self::HOUR, $hour - 5 * self::HOUR];
        $this->options[ErrorReporter::GAPS_OPTION] = [$gap];

        ErrorReporter::thresholdChanged(RequestLog::OFF, 500);

        self::assertSame([$gap, [$gap[1], $hour]], $this->gaps());
    }

    public function testNeverMovesTheLastHourSentBackwards(): void
    {
        $this->lastSent('2026-12-23T20:00:00Z');
        Functions\when('wp_remote_post')->alias(function (): array {
            // Another run went further while this one waited, and only the first answer is a success.
            $this->posted[] = [];
            if (count($this->posted) > 1) {
                return ['code' => 503, 'body' => ''];
            }
            $this->lastSent('2026-12-24T11:00:00Z');

            return ['code' => 204, 'body' => ''];
        });

        $this->send();

        self::assertSame(strtotime('2026-12-24T11:00:00Z'), $this->options[ErrorReporter::HOUR_OPTION]);
    }

    public function testKeepsNothingFromARequestAnsweredAfterAReconnectionWithTheSameToken(): void
    {
        $this->lastSent('2026-12-23T20:00:00Z');
        Functions\when('wp_remote_post')->alias(function (): array {
            $this->posted[] = [];
            $this->options[SiteToken::CONNECTION_OPTION] = 'another';
            $this->lastSent('2026-12-24T11:00:00Z');

            return ['code' => 204, 'body' => ''];
        });

        $this->send();

        self::assertCount(1, $this->posted);
        self::assertSame(strtotime('2026-12-24T11:00:00Z'), $this->options[ErrorReporter::HOUR_OPTION]);
    }

    public function testStoresTheHourEvenWhenTheEventIsStillScheduled(): void
    {
        Functions\when('add_option')->alias(function (string $name, mixed $value): bool {
            $this->options[$name] ??= $value;

            return true;
        });
        Functions\when('wp_next_scheduled')->justReturn(time());

        self::assertTrue(ErrorReporter::schedule());
        self::assertArrayHasKey(ErrorReporter::HOUR_OPTION, $this->options);
    }

    public function testStartsFromTheCurrentHourWithoutAKnownOne(): void
    {
        $this->send();

        self::assertSame([], $this->posted);
        self::assertSame(strtotime('2026-12-24T11:00:00Z'), $this->options[ErrorReporter::HOUR_OPTION]);
    }

    /**
     * A line as RequestLog writes it, for a REST request no route matched.
     *
     * @param list<string> $reasons
     * @param array<string, mixed> $fields
     */
    private function request(string $path, string $time, array $reasons, array $fields = []): void
    {
        $record = $fields + ['time' => $time, 'reasons' => $reasons, 'kind' => 'rest', 'method' => 'GET', 'uri' => '/wp-json/a@b.com', 'route' => '/a@b.com', 'ms' => 30.0, 'queries' => 4, 'sampleRate' => 0.5, 'code' => []];
        file_put_contents($path, (is_file($path) ? '' : ProfileLog::LOG_GUARD) . json_encode($record) . "\n", FILE_APPEND);
    }

    public function testNoRequestedPathOrActionIsInTheBody(): void
    {
        $this->lastSent('2026-12-24T10:00:00Z');
        $this->request(ProfileLog::samplePath(), '2026-12-24T11:05:00Z', ['sample']);
        $this->request(ProfileLog::logPath(), '2026-12-24T11:06:00Z', ['slow'], ['kind' => 'ajax', 'action' => 'abcom']);
        $this->request(ProfileLog::logPath(), '2026-12-24T11:07:00Z', ['slow'], ['kind' => 'page', 'uri' => '/a@b.com']);

        $this->send();

        $body = (string) json_encode($this->posted);
        self::assertStringNotContainsString('a@b.com', $body);
        self::assertStringNotContainsString('abcom', $body);
        self::assertSame('unmatched', self::at($this->hours(), 0, 'endpoints', 0, 'name'));
        self::assertSame(2, self::at($this->hours(), 0, 'endpoints', 0, 'requests'));
    }

    public function testLeavesTheEndpointsOutOfAnHourOnlyTheSampleLogLost(): void
    {
        $this->lastSent('2026-12-24T09:00:00Z');
        $previous = substr(ProfileLog::samplePath(), 0, -4) . '.1.php';
        $this->request($previous, '2026-12-24T10:30:00Z', ['sample']);
        $this->request(ProfileLog::logPath(), '2026-12-24T10:40:00Z', ['slow'], ['code' => [['label' => 'route Catalog::get', 'selfMs' => 800.0, 'selfQueries' => 4]]]);
        $this->request(ProfileLog::samplePath(), '2026-12-24T11:10:00Z', ['sample']);

        $this->send();

        [$lost, $held] = $this->hours();
        self::assertArrayNotHasKey('endpoints', $lost);
        self::assertSame('route Catalog::get', self::at($lost, 'code', 0, 'label'));
        self::assertSame(1, self::at($held, 'endpoints', 0, 'sampled'));
    }

    public function testCountsNoEndpointWithSamplingOff(): void
    {
        $this->lastSent('2026-12-24T10:00:00Z');
        $this->options[RequestLog::SAMPLE_OPTION] = 0;

        $this->send();

        self::assertArrayNotHasKey('endpoints', $this->hours()[0] ?? []);
    }

    public function testSendsTheHoursStillHeldAgainAfterAnUpdate(): void
    {
        unset($this->options[ErrorReporter::FORMAT_OPTION]);
        $this->lastSent('2026-12-24T11:00:00Z');
        $this->request(ProfileLog::logPath(), '2026-12-24T09:30:00Z', ['slow']);

        $this->send();
        $this->send();

        self::assertCount(1, $this->posted);
        self::assertSame(['2026-12-24T09:00:00Z', '2026-12-24T10:00:00Z', '2026-12-24T11:00:00Z'], array_column($this->hours(), 'hour'));
    }

    public function testSendsTheHoursStillHeldOnceMoreFromTheSecondFormat(): void
    {
        $this->options[ErrorReporter::FORMAT_OPTION] = 2;
        $this->lastSent('2026-12-24T11:00:00Z');
        $this->request(ProfileLog::logPath(), '2026-12-24T09:30:00Z', ['slow']);

        $this->send();
        $this->send();

        self::assertCount(1, $this->posted);
        self::assertSame(['2026-12-24T09:00:00Z', '2026-12-24T10:00:00Z', '2026-12-24T11:00:00Z'], array_column($this->hours(), 'hour'));
    }

    /** @return array<string, array{bool, list<string>}> */
    public static function connections(): array
    {
        return [
            // The logs are older than the event: an update from a version without the hourly report.
            'connected before the update' => [true, ['3 hours ago', '2 hours ago', '1 hour ago']],
            'a token just saved'          => [false, []],
        ];
    }

    /** @param list<string> $sent */
    #[DataProvider('connections')]
    public function testSendsTheOlderHoursOfASiteConnectedBeforeOnly(bool $connectedBefore, array $sent): void
    {
        unset($this->options[ErrorReporter::FORMAT_OPTION]);
        Functions\when('add_option')->alias(function (string $name, mixed $value): bool {
            if (isset($this->options[$name])) {
                return false;
            }
            $this->options[$name] = $value;

            return true;
        });
        Functions\when('wp_next_scheduled')->justReturn(self::NOW);
        $this->request(ProfileLog::logPath(), gmdate('Y-m-d\\TH:i:s\\Z', time() - 3 * self::HOUR), ['slow']);
        $now = time();

        ErrorReporter::schedule($connectedBefore);
        (new ErrorReporter())->send($now);
        (new ErrorReporter())->send($now);

        self::assertCount($sent === [] ? 0 : 1, $this->posted);
        if ($sent !== []) {
            $first = $now - $now % self::HOUR - 3 * self::HOUR;
            self::assertSame(
                [$first, $first + self::HOUR, $first + 2 * self::HOUR],
                array_map(static fn(mixed $hour): int|false => strtotime(is_string($hour) ? $hour : ''), array_column($this->hours(), 'hour')),
            );
        }
    }

    public function testSendsNothingAgainFromBeforeTheOldestPauseStillKnown(): void
    {
        unset($this->options[ErrorReporter::FORMAT_OPTION]);
        $this->lastSent('2026-12-24T11:00:00Z');
        // An earlier pause may have been dropped when this one was recorded.
        $this->options[ErrorReporter::GAPS_OPTION] = [[strtotime('2026-12-24T09:00:00Z'), strtotime('2026-12-24T09:00:00Z')]];
        $this->request(ProfileLog::logPath(), '2026-12-24T07:30:00Z', ['slow']);

        $this->send();

        self::assertSame(['2026-12-24T10:00:00Z', '2026-12-24T11:00:00Z'], array_column($this->hours(), 'hour'));
    }

    public function testSendsNothingAgainOnASiteThatJustConnected(): void
    {
        unset($this->options[ErrorReporter::FORMAT_OPTION]);
        Functions\when('add_option')->alias(function (string $name, mixed $value): bool {
            if (isset($this->options[$name])) {
                return false;
            }
            $this->options[$name] = $value;

            return true;
        });
        Functions\when('wp_next_scheduled')->justReturn(time());

        // Already connected before the update: its hours are still to send again.
        $this->lastSent('2026-12-24T11:00:00Z');
        ErrorReporter::schedule();
        self::assertArrayNotHasKey(ErrorReporter::FORMAT_OPTION, $this->options);

        unset($this->options[ErrorReporter::HOUR_OPTION]);
        ErrorReporter::schedule();
        self::assertSame(3, $this->options[ErrorReporter::FORMAT_OPTION]);
    }
}
