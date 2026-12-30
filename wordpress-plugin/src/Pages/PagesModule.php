<?php

declare(strict_types=1);

namespace Loopress\Pages;

use Loopress\Contract\Module;
use Loopress\Pages\Frontend\ChildThemeStyles;
use Loopress\Pages\Frontend\PageFilters;
use Loopress\Pages\RestApi\ChildThemeController;
use Loopress\Pages\RestApi\PagesController;
use Loopress\PostTypes\DeclaredTypesController;
use Loopress\Shared\AutoloadedOptions;
use Loopress\Shared\Narrow;

// Pages (`lps page`), block patterns (`lps pattern`, through the declared types routes),
// and the Loopress child theme: templates, parts and CSS (`lps theme child`). Full only.
final readonly class PagesModule implements Module
{
    /** @psalm-api built by the DI container */
    public function __construct(
        private PatternService $patterns,
        private PagesController $pagesController,
        private PageFilters $pageFilters,
        private ChildThemeStyles $childThemeStyles,
        private ChildThemeSkip $childThemeSkip,
    ) {}

    public function boot(): void
    {
        $this->childThemeSkip->register();

        // Push log entries reported by this feature's `lps` command (the shared Pushes module
        // reads them through this filter, never referenced from here by class).
        add_filter('loopress_push_resources', static fn(array $resources): array => $resources + [
            'page:push'           => ['label' => 'Pages', 'routes' => ['/pages']],
            'theme:child:push' => ['label' => 'Block templates', 'routes' => ['/child-theme']],
            'pattern:push'        => ['label' => 'Patterns', 'routes' => ['/patterns']],
        ]);

        add_action('init', [$this->patterns, 'register'], 20);
        add_filter(AutoloadedOptions::FILTER, static fn(array $options): array => $options + [PatternService::OPTION => []]);
        // Told its route and label, so built here rather than by the container.
        add_action('rest_api_init', fn() => (new DeclaredTypesController($this->patterns, 'patterns', 'Pattern'))->register_routes());

        add_action('rest_api_init', fn() => $this->pagesController->register_routes());
        // Built when used, not by the container: its constructor reads get_theme_root(), which a
        // theme may filter after plugins_loaded.
        add_action('rest_api_init', fn() => (new ChildThemeController())->register_routes());
        // Read by the shared Capabilities module through this filter, never referenced from there.
        add_filter('loopress_capabilities', static function (array $capabilities): array {
            $capabilities['theme'] = Narrow::map($capabilities['theme'] ?? null) + ['child' => (new ChildThemeController())->summary()];

            return $capabilities;
        });
        $this->pageFilters->register();
        $this->childThemeStyles->register();
    }
}
