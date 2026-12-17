<?php

declare(strict_types=1);

namespace Loopress;

use Loopress\Contract\FeatureProvider;
use Loopress\Contract\Module;
use Loopress\Infrastructure\AutoloadedOptions;

final class Plugin
{
    /**
     * The features both editions ship, in boot order. Full adds its own through
     * `loopress_feature_definitions` and `loopress_module_classes` (loopress.php).
     *
     * @var list<class-string<FeatureProvider>>
     */
    private const LIGHT_FEATURES = [
        AdminPage\Feature::class,
        Acf\Feature::class,
        Options\Feature::class,
        Menu\Feature::class,
        PostTypes\Feature::class,
        RestCache\Feature::class,
        Form\Feature::class,
        Pushes\Feature::class,
        Snapshots\Feature::class,
        Content\Feature::class,
        Capabilities\Feature::class,
        Themes\Feature::class,
    ];

    /**
     * The definitions of the features both editions ship. Every one must compile (see
     * ContainerFactory): no closure using $this or self/static/parent.
     *
     * @return array<string, mixed>
     */
    public static function definitions(): array
    {
        return array_merge(...array_map(static fn(string $feature): array => $feature::definitions(), self::LIGHT_FEATURES));
    }

    /** @return list<class-string<Module>> */
    public static function moduleClasses(): array
    {
        return array_merge(...array_map(static fn(string $feature): array => $feature::moduleClasses(), self::LIGHT_FEATURES));
    }

    public function __construct()
    {
        /** @var array<string, mixed> $definitions */
        $definitions = apply_filters('loopress_feature_definitions', self::definitions());
        $container   = ContainerFactory::create($definitions);

        /** @var array<int, class-string<Module>> $moduleClasses */
        $moduleClasses = apply_filters('loopress_module_classes', self::moduleClasses());

        foreach ($moduleClasses as $moduleClass) {
            /** @var Module $module */
            $module = $container->get($moduleClass);
            $module->boot();
        }

        // After boot(): each module adds its options to the filter there.
        AutoloadedOptions::ensure();
    }
}
