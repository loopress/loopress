<?php

declare(strict_types=1);

namespace Loopress\Pages\Module;

use Loopress\Contract\Module;
use Loopress\Infrastructure\AutoloadedOptions;
use Loopress\Infrastructure\Narrow;
use Loopress\Pages\Frontend\ChildThemeStyles;
use Loopress\Pages\Frontend\PageFilters;
use Loopress\Pages\RestApi\PagesController;
use Loopress\Pages\RestApi\ChildThemeController;
use Loopress\Pages\Service\PatternService;
use Loopress\PostTypes\RestApi\DeclaredTypesController;

// Static pages (`lps page`), block patterns (`lps pattern`, through the declared types routes),
// and the Loopress child theme: templates, parts and CSS (`lps theme child`). Full only.
final class PagesModule implements Module
{
    public function boot(): void
    {
        // Push log entries reported by this feature's `lps` command (the shared Pushes module
        // reads them through this filter, never referenced from here by class).
        add_filter('loopress_push_resources', static fn(array $resources): array => $resources + [
            'page:push'           => ['label' => 'Pages', 'routes' => ['/pages']],
            'theme:child:push' => ['label' => 'Block templates', 'routes' => ['/child-theme']],
            'pattern:push'        => ['label' => 'Patterns', 'routes' => ['/patterns']],
        ]);

        $patterns = new PatternService();
        add_action('init', [$patterns, 'register'], 20);
        add_filter(AutoloadedOptions::FILTER, static fn(array $options): array => $options + [PatternService::OPTION => []]);
        add_action('rest_api_init', static fn() => (new DeclaredTypesController($patterns, 'patterns', 'Pattern'))->register_routes());

        add_action('rest_api_init', fn() => (new PagesController())->register_routes());
        add_action('rest_api_init', fn() => (new ChildThemeController())->register_routes());
        // Read by the shared Capabilities module through this filter, never referenced from there.
        add_filter('loopress_capabilities', static function (array $capabilities): array {
            $capabilities['theme'] = Narrow::map($capabilities['theme'] ?? null) + ['child' => (new ChildThemeController())->summary()];

            return $capabilities;
        });
        (new PageFilters())->register();
        (new ChildThemeStyles())->register();
    }
}
