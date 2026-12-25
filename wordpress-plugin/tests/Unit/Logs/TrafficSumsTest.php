<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Logs;

use Loopress\Logs\TrafficSums;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Tests\Unit\DigsIntoArrays;

final class TrafficSumsTest extends BrainMonkeyTestCase
{
    use DigsIntoArrays;

    /**
     * @param array<string, mixed> $fields
     * @return array<string, mixed>
     */
    private static function line(array $fields = []): array
    {
        return $fields + ['reasons' => ['sample'], 'kind' => 'rest', 'method' => 'GET', 'route' => '/shop/v1/items', 'registered' => true, 'ms' => 30.0, 'queries' => 10, 'sampleRate' => 1.0, 'code' => []];
    }

    public function testEachSampledLineStandsForTheRequestsItsRateSays(): void
    {
        $sums = new TrafficSums();
        $sums->add(self::line(['ms' => 25, 'sampleRate' => 0.5]), true);
        $sums->add(self::line(['ms' => 25.1, 'sampleRate' => 0.1, 'queries' => 3]), true);
        $sums->add(self::line(['ms' => 9000.0]), true);
        // Slow and failed lines count apart, from profile.php: exact, never weighted.
        $sums->add(self::line(['reasons' => ['slow', 'sample'], 'sampleRate' => 0.1]), false);
        $sums->add(self::line(['reasons' => ['error', 'slow']]), false);
        // Logged only for its error.
        $sums->add(self::line(['reasons' => ['exception']]), false);

        self::assertSame([[
            'kind' => 'rest', 'method' => 'GET', 'name' => '/shop/v1/items', 'sampled' => 3, 'requests' => 13, 'queries' => 60,
            'buckets' => [2, 10, 0, 0, 0, 0, 0, 0, 0, 1], 'slow' => 2, 'failed' => 1,
        ],], $sums->endpoints());
    }

    public function testNothingAVisitorTypedGetsOut(): void
    {
        $sums  = new TrafficSums();
        $email = 'jane@example.com';
        // No route matched: the line holds the requested path.
        $sums->add(self::line(['route' => "/wp/v2/{$email}", 'registered' => null, 'uri' => "/wp-json/wp/v2/{$email}"]), true);
        $sums->add(self::line(['kind' => 'ajax', 'method' => $email, 'action' => 'janeexamplecom', 'registered' => null]), true);
        $sums->add(self::line(['kind' => 'page', 'uri' => "/{$email}", 'route' => null]), true);
        $sums->add(self::line(['kind' => 'cron', 'method' => 'POST']), true);
        $sums->add(self::line(['kind' => 'ajax', 'action' => 'heartbeat']), true);

        $rows = $sums->endpoints();

        self::assertStringNotContainsString('jane', (string) json_encode($rows));
        self::assertEqualsCanonicalizing(
            ['rest GET unmatched', 'ajax  unmatched', 'page GET ', 'cron  ', 'ajax GET heartbeat'],
            array_map(static fn(array $row): string => "{$row['kind']} {$row['method']} {$row['name']}", $rows),
        );
    }

    public function testARouteWithASchemeInItsPatternKeepsAName(): void
    {
        $sums = new TrafficSums();
        $sums->add(self::line(['route' => '/shop/v1/(?P<url>https://.+)']), true);

        self::assertSame('/shop/v1/(?P<url>https:/.+)', $sums->endpoints()[0]['name'] ?? null);
    }

    public function testTheCodeOfSlowAndFailedRequestsOnly(): void
    {
        $sums  = new TrafficSums();
        $entry = ['label' => 'route Catalog::get', 'calls' => 3, 'totalMs' => 90.0, 'selfMs' => 40.4, 'selfQueries' => 7];
        $sums->add(self::line(['reasons' => ['slow'], 'code' => [$entry]]), false);
        $sums->add(self::line(['reasons' => ['error'], 'code' => [$entry + ['interrupted' => true]]]), false);
        $sums->add(self::line(['reasons' => ['exception'], 'code' => [$entry]]), false);
        $sums->add(self::line(['code' => [$entry]]), true);

        self::assertSame([['label' => 'route Catalog::get', 'count' => 2, 'selfMs' => 81, 'queries' => 14, 'interrupted' => 1]], $sums->code());
    }

    public function testWhatIsPastTheCapsIsSummedInOneRow(): void
    {
        $sums = new TrafficSums();
        for ($i = 1; $i <= TrafficSums::MAX_ENDPOINTS + 2; ++$i) {
            $sums->add(self::line(['route' => "/r/{$i}", 'queries' => 1000 - $i]), true);
        }
        for ($i = 1; $i <= TrafficSums::MAX_CODE + 2; ++$i) {
            $sums->add(self::line(['reasons' => ['slow'], 'code' => [['label' => "hook {$i}", 'selfMs' => 1000 - $i, 'selfQueries' => 1]]]), false);
        }

        $endpoints = $sums->endpoints();
        $code      = $sums->code();

        // Past the 50 first: the two cheapest of the sampled ones, and that of the slow lines.
        self::assertCount(TrafficSums::MAX_ENDPOINTS + 1, $endpoints);
        self::assertSame(
            ['kind' => null, 'method' => null, 'name' => 'other', 'sampled' => 2, 'requests' => 2, 'queries' => 949 + 948, 'buckets' => [0, 2, 0, 0, 0, 0, 0, 0, 0, 0], 'slow' => TrafficSums::MAX_CODE + 2, 'failed' => 0],
            self::at($endpoints, TrafficSums::MAX_ENDPOINTS),
        );
        self::assertCount(TrafficSums::MAX_CODE + 1, $code);
        self::assertSame(['label' => 'other', 'count' => 2, 'selfMs' => 979 + 978, 'queries' => 2, 'interrupted' => 0], self::at($code, TrafficSums::MAX_CODE));
    }
}
