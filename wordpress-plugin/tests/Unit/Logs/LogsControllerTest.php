<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Logs;

use Loopress\Logs\LogsController;
use PHPUnit\Framework\TestCase;

final class LogsControllerTest extends TestCase
{
    private string $file;

    protected function setUp(): void
    {
        parent::setUp();
        $this->file = (string) tempnam(sys_get_temp_dir(), 'loopress-log');
    }

    protected function tearDown(): void
    {
        unlink($this->file);
        parent::tearDown();
    }

    public function testASmallFileIsReadWhole(): void
    {
        file_put_contents($this->file, "first\n\nsecond\n");

        self::assertSame(['first', 'second'], (new LogsController())->tail($this->file));
    }

    public function testAHugeFileIsReadFromItsEndWithoutTheCutLine(): void
    {
        file_put_contents($this->file, str_repeat("old line\n", 70_000) . "last line\n");

        $lines = (new LogsController())->tail($this->file);

        self::assertSame('last line', end($lines));
        self::assertLessThan(70_000, count($lines));
        self::assertSame(['old line', 'last line'], array_values(array_unique($lines)));
    }
}
