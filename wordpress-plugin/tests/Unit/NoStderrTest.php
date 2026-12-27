<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit;

use PHPUnit\Framework\TestCase;
use RecursiveDirectoryIterator;
use RecursiveIteratorIterator;
use SplFileInfo;

/**
 * Infection stops its initial test run at the first byte on stderr, so one test writing there
 * breaks the mutation report while the suite itself stays green.
 */
class NoStderrTest extends TestCase
{
    public function test_no_test_writes_on_stderr(): void
    {
        $offenders = [];
        $files = new RecursiveIteratorIterator(
            new RecursiveDirectoryIterator(dirname(__DIR__), RecursiveDirectoryIterator::SKIP_DOTS)
        );
        foreach ($files as $file) {
            if (!$file instanceof SplFileInfo) {
                continue;
            }
            $path = $file->getPathname();
            if (!str_ends_with($path, '.php') || $path === __FILE__) {
                continue;
            }
            if (preg_match('~\bSTDERR\b|php://stderr~', (string) file_get_contents($path)) === 1) {
                $offenders[] = $path;
            }
        }

        self::assertSame([], $offenders);
    }
}
