<?php

declare(strict_types=1);

namespace Loopress\Tests\Stubs;

// One file, on a disk with $room bytes left: a write past it is cut short, as on a real full disk.
final class FullDiskStream
{
    public static string $content = '';

    public static int $room = 0;

    /** @var resource|null set by PHP */
    public $context;

    public function stream_open(): bool
    {
        return true;
    }

    public function stream_write(string $data): int
    {
        $written = substr($data, 0, self::$room);
        self::$room -= strlen($written);
        self::$content .= $written;

        return strlen($written);
    }

    public function stream_truncate(int $size): bool
    {
        self::$content = substr(self::$content, 0, $size);

        return true;
    }

    public function stream_lock(): bool
    {
        return true;
    }

    /** @return array{size: int, mode: int} */
    public function stream_stat(): array
    {
        return ['size' => strlen(self::$content), 'mode' => 0100644];
    }

    /** @return array{size: int, mode: int} */
    public function url_stat(string $path): array
    {
        return str_ends_with($path, '.php') ? $this->stream_stat() : ['size' => 0, 'mode' => 0040755];
    }
}
