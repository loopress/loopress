<?php

declare(strict_types=1);

namespace Loopress\Contract;

/**
 * One per feature, Light and Full alike (`<Feature>/Feature.php`): the PHP-DI definitions
 * autowiring can't guess, and the Module classes to boot. Light features are listed in
 * Plugin.php, Full ones in the LOOPRESS_FULL_START block of loopress.php.
 */
interface FeatureProvider
{
    /** @return array<string, mixed> */
    public static function definitions(): array;

    /** @return array<int, class-string<Module>> */
    public static function moduleClasses(): array;
}
