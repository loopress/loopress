<?php

declare(strict_types=1);

namespace Loopress\Shared;

// A request Loopress refuses as malformed: HTTP 400 through MapsServiceExceptions.
final class InvalidRequestException extends \RuntimeException {}
