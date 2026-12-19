<?php

declare(strict_types=1);

namespace Loopress\Shared;

// A write whose expectedRevision no longer matches what is on WordPress: something changed it
// since the caller last read it. The write is refused instead of overwriting that change, and the
// caller re-reads and retries. HTTP 412 through MapsServiceExceptions.
final class StaleRevisionException extends \RuntimeException {}
