<?php

declare(strict_types=1);

namespace Loopress\Form;

use Loopress\Contract\FeatureProvider;
use Loopress\Contract\Module;
use Loopress\Form\Infrastructure\WPFormsProvider;
use Loopress\Form\Module\FormModule;
use Loopress\Form\Service\FormService;

use function DI\factory;

/**
 * Forms of the supported form plugins (`lps form`).
 * Shipped in both editions, listed in Plugin.php.
 * @psalm-api
 */
final class Feature implements FeatureProvider
{
    /** @return array<string, mixed> */
    public static function definitions(): array
    {
        return [
            // FormService takes a variadic list of providers, which autowiring can't guess:
            // one per supported form plugin, WPForms only today.
            FormService::class => factory(static fn(WPFormsProvider $wpForms): FormService => new FormService($wpForms)),
        ];
    }

    /** @return array<int, class-string<Module>> */
    public static function moduleClasses(): array
    {
        return [FormModule::class];
    }
}
