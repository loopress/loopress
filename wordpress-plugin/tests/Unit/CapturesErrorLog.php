<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit;

/** Reads what the code under test sends to error_log(), which phpunit.xml otherwise drops. */
trait CapturesErrorLog
{
    /** @param callable(): mixed $work */
    private function errorLogOf(callable $work): string
    {
        $log      = (string) tempnam(sys_get_temp_dir(), 'loopress-log-');
        $previous = (string) ini_set('error_log', $log); // phpcs:ignore WordPress.PHP.IniSet.Risky -- the test's own process, put back below

        try {
            $work();

            return (string) file_get_contents($log);
        } finally {
            ini_set('error_log', $previous); // phpcs:ignore WordPress.PHP.IniSet.Risky -- puts back the value of phpunit.xml
            unlink($log);
        }
    }
}
