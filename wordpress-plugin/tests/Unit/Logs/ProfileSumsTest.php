<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Logs;

use Loopress\Logs\ProfileSums;
use Loopress\Shared\LogRedactor;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Tests\Unit\DigsIntoArrays;

final class ProfileSumsTest extends BrainMonkeyTestCase
{
    use DigsIntoArrays;

    private const string FIXTURES = __DIR__ . '/../../fixtures/performance/';

    private static function sums(?int $since = null, string $endpoint = '', bool $loopress = false): ProfileSums
    {
        $sums = new ProfileSums(new LogRedactor(), $since, $endpoint, $loopress);
        foreach (['profile' => false, 'profile-sample' => true] as $log => $sample) {
            foreach ((array) file(self::FIXTURES . $log . '.log') as $line) {
                $sums->add((string) $line, $sample);
            }
        }

        return $sums;
    }

    // expected.json is what the Performance tab's profile.ts gave on the same lines, before these
    // sums replaced it.
    public function testSameResultAsTheTabGaveOnTheSameLines(): void
    {
        $expected = json_decode((string) file_get_contents(self::FIXTURES . 'expected.json'), true);
        $result   = self::sums()->result();
        // Added here: where each piece of code is.
        $result['code'] = array_map(static fn(array $row): array => array_diff_key($row, ['file' => true, 'line' => true]), self::rows($result, 'code'));

        self::assertEqualsWithDelta($expected, $result, 0.000001);
    }

    public function testSinceLeavesOutOlderRequests(): void
    {
        $result = self::sums(since: (int) strtotime('2026-12-22T20:35:00Z'))->result();

        self::assertSame(['rest POST /wp-json/loopress-api/v1/refresh'], array_column(self::rows($result, 'endpoints'), 'key'));
    }

    public function testTheEndpointFilterKeepsItsRequestsOnly(): void
    {
        $result = self::sums(endpoint: 'AJAX heart')->result();

        self::assertSame(['ajax heartbeat'], array_column(self::rows($result, 'endpoints'), 'key'));
        self::assertSame(['action cart.php::count'], array_column(self::rows($result, 'code'), 'key'));
        self::assertSame([], $result['traffic']);
        self::assertSame([], $result['errors']);
    }

    public function testThePluginsOwnRequestsCanBeKept(): void
    {
        $result = self::sums(loopress: true)->result();

        self::assertContains('rest GET /loopress/v1/logs', array_column(self::rows($result, 'endpoints'), 'key'));
        self::assertSame(0, $result['hidden']);
    }

    public function testPathsAreRedactedAsInTheLogs(): void
    {
        $sums = new ProfileSums(new LogRedactor());
        $sums->add('{"reasons":["slow"],"kind":"page","method":"GET","uri":"/unsubscribe/jane@example.com","ms":900}', false);

        self::assertStringNotContainsString('jane@example.com', (string) json_encode($sums->result()));
    }

    public function testCodeAndErrorsAreRedactedAsInTheLogs(): void
    {
        $sums = new ProfileSums(new LogRedactor(['site-token' => 'tok-4f9a8b7c6d5e']));
        $sums->add('{"reasons":["slow","error"],"kind":"page","ms":900,"code":[{"label":"action tok-4f9a8b7c6d5e.php::run","selfMs":5}],"errors":[{"type":"Error","file":"/srv/tok-4f9a8b7c6d5e.php","line":3,"label":"tok-4f9a8b7c6d5e"}]}', false);
        $result = $sums->result();

        self::assertStringNotContainsString('tok-4f9a8b7c6d5e', (string) json_encode($result));
        $file = self::rows($result, 'code')[0]['file'] ?? null;
        self::assertIsString($file);
        self::assertStringStartsWith('hooks/', $file);
    }

    public function testAHookLabelNamesItsFile(): void
    {
        $files = array_column(self::rows(self::sums()->result(), 'code'), 'file', 'key');

        self::assertSame('hooks/cart.php', $files['action cart.php::count'] ?? null);
    }

    /**
     * @param array<string, mixed> $result
     * @return list<array<string, mixed>>
     */
    private static function rows(array $result, string $table): array
    {
        $rows = $result[$table] ?? null;
        self::assertIsArray($rows);

        return array_values(array_map(self::map(...), $rows));
    }

    /** @return array<string, mixed> */
    private static function map(mixed $row): array
    {
        self::assertIsArray($row);

        return array_combine(array_map(strval(...), array_keys($row)), $row);
    }
}
