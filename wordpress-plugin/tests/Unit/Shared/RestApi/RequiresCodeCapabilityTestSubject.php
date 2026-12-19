<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Shared\RestApi;

use Loopress\Shared\RestApi\RequiresCodeCapability;
use WP_Error;

/**
 * Exposes the RequiresCodeCapability trait to RequiresCodeCapabilityTest. A named class, not an
 * anonymous one, so PHPStan knows codePermissionCallbackForTest() exists.
 */
final class RequiresCodeCapabilityTestSubject
{
    use RequiresCodeCapability;

    /** @return callable(mixed...): (bool|WP_Error) */
    public function codePermissionCallbackForTest(string $capability = 'manage_options'): callable
    {
        return $this->codePermissionCallback($capability);
    }
}
