<?php

declare(strict_types=1);

namespace Loopress\Infrastructure;

// A payload over its byte budget: HTTP 413 through MapsServiceExceptions.
final class TooLargeException extends \RuntimeException {}
