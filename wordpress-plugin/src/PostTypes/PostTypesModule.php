<?php

declare(strict_types=1);

namespace Loopress\PostTypes;

use Loopress\Contract\Module;
use Loopress\Shared\Narrow;
use Loopress\PostTypes\Service\PostMetaService;
use Loopress\PostTypes\Service\PostTypeService;
use Loopress\PostTypes\Service\RoleService;
use Loopress\PostTypes\Service\TaxonomyService;
use Loopress\Shared\AutoloadedOptions;

// Post types (`lps cpt`), taxonomies (`lps taxonomy`), post meta keys (`lps meta`) and roles
// (`lps role`) declared as JSON files.
final readonly class PostTypesModule implements Module
{
    /** @psalm-api built by the DI container */
    public function __construct(
        private PostTypeService $postTypes,
        private TaxonomyService $taxonomies,
        private PostMetaService $postMeta,
        private RoleService $roles,
    ) {}

    public function boot(): void
    {
        // Read on every request (register() and flushIfNeeded() below). The flush flag starts at 1,
        // not 0: AutoloadedOptions can still insert its value over a 1 a declaration save wrote in the
        // same instant, and a 1 can only cost one extra flush where a 0 would leave the new rewrite
        // rules out (404s on the new URLs). The first request after install or upgrade flushes once.
        add_filter(AutoloadedOptions::FILTER, static fn(array $options): array => $options + [
            PostTypeService::OPTION       => [],
            TaxonomyService::OPTION       => [],
            PostMetaService::OPTION       => [],
            RoleService::OPTION           => [],
            PostTypeService::FLUSH_OPTION => 1,
        ]);

        // Priority 9, before the default 10: plugins that read post types during `init` and cache
        // them (Rank Math's labels) see ours. A slug registered earlier is skipped, one registered
        // again later replaces ours: both are reported as a conflict (AbstractDeclaredTypeService::
        // register() and isOurs()). Taxonomies one step earlier (8), the order WordPress
        // recommends for rewrite rules.
        add_action('init', [$this->taxonomies, 'register'], 8);
        add_action('init', [$this->postTypes, 'register'], 9);
        // Post meta after the post types, so a key whose post type comes from cpt/ finds it registered.
        add_action('init', [$this->postMeta, 'register'], 21);
        // One flag for post types and taxonomies (AbstractDeclaredTypeService::FLUSH_OPTION), so one flush.
        add_action('init', [$this->postTypes, 'flushIfNeeded'], 21);
        // WP_Roles is built right after plugins_loaded, when this runs, and again on switch_to_blog().
        add_action('wp_roles_init', [$this->roles, 'registerOn']);
        if (did_action('wp_roles_init') > 0) {
            $this->roles->registerOn(wp_roles());
        }
        add_filter('pre_update_option', [$this->roles, 'keepOutOfDatabase'], 10, 2);
        add_filter('loopress_notifications', /** @param list<array<string, string>> $items */ function (array $items): array {
            $skipped = [];
            foreach ([
                __('Post type', 'loopress') => $this->postTypes,
                __('Taxonomy', 'loopress')  => $this->taxonomies,
                __('Meta key', 'loopress')  => $this->postMeta,
                __('Role', 'loopress')      => $this->roles,
            ] as $kind => $service) {
                foreach ($service->registered() as $item) {
                    $row = Narrow::map($item);
                    if (($row['conflict'] ?? false) === true) {
                        $skipped[] = $kind . ' ' . Narrow::string($row['slug'] ?? $row['key'] ?? null, '');
                    }
                }
            }
            if ($skipped !== []) {
                $items[] = [
                    'id'     => 'declarations-skipped',
                    'status' => 'warning',
                    /* translators: %s: the skipped declarations, e.g. "Post type book, Role editor". */
                    'label'  => sprintf(__('Loopress declarations skipped: %s', 'loopress'), implode(', ', $skipped)),
                ];
            }

            return $items;
        });
        // One controller per service, told its route and label: built here, not by the container.
        add_action('rest_api_init', function (): void {
            (new DeclaredTypesController($this->postTypes, 'post-types', 'Post type'))->register_routes();
            (new DeclaredTypesController($this->taxonomies, 'taxonomies', 'Taxonomy'))->register_routes();
            (new DeclaredTypesController($this->postMeta, 'post-meta', 'Post meta'))->register_routes();
            (new DeclaredTypesController($this->roles, 'roles', 'Role'))->register_routes();
        });
    }
}
