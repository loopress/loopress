<?php

declare(strict_types=1);

namespace Loopress\Snapshots;

final class SnapshotTooLargeException extends \RuntimeException
{
    public function __construct(public readonly int $size)
    {
        parent::__construct('Snapshot too large');
    }
}
