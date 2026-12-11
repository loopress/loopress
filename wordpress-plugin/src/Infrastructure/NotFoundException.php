<?php

declare(strict_types=1);

namespace Loopress\Infrastructure;

// The resource a request names does not exist: HTTP 404 through MapsServiceExceptions.
final class NotFoundException extends \RuntimeException {}
