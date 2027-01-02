<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Shared\RestApi;

use Brain\Monkey\Functions;
use Loopress\Acf\AcfController;
use Loopress\AdminPage\NotificationsController;
use Loopress\Api\Infrastructure\ApiDirectory;
use Loopress\Api\RestApi\ApiFilesController;
use Loopress\Api\RestApi\ApiNamespaceController;
use Loopress\Apps\AppsController;
use Loopress\Apps\AppsDiagnostics;
use Loopress\Apps\Infrastructure\AppsDirectory;
use Loopress\Apps\Infrastructure\AppStore;
use Loopress\Blocks\BlockFilesController;
use Loopress\Capabilities\CapabilitiesController;
use Loopress\Dependencies\ComposerController;
use Loopress\Form\FormController;
use Loopress\Logs\LogsController;
use Loopress\Menu\MenuController;
use Loopress\Options\OptionsController;
use Loopress\Pages\RestApi\ChildThemeController;
use Loopress\Pages\RestApi\PagesController;
use Loopress\PostTypes\DeclaredTypesController;
use Loopress\PostTypes\Service\PostTypeService;
use Loopress\Pushes\PushesController;
use Loopress\Sentry\SentryConsentController;
use Loopress\Settings\SettingsController;
use Loopress\SiteReport\SiteTokenController;
use Loopress\Snapshots\SnapshotsController;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Themes\ThemeController;
use Loopress\Update\RestApi\UpdateController;
use Loopress\Update\RestApi\UsageStatsController;
use PHPUnit\Framework\Attributes\DataProvider;

// The REST contract the CLI and wp-admin rely on: for every route, the method that answers and the
// rules WordPress applies to each argument before it runs. An argument that stops being required,
// or a changed default, changes what a push writes without any controller test noticing.
class RouteContractTest extends BrainMonkeyTestCase
{
    // Stands for a closure of the controller: what it accepts is tested next to the controller.
    private const string CLOSURE = '(closure)';
    private const array ACF_TYPE = ['required' => true, 'type' => 'string', 'enum' => ['field-groups', 'options-pages', 'post-types', 'taxonomies']];

    /** @return array<string, array{string, array<string, array{string, array<mixed>}>}> */
    public static function contracts(): array
    {
        return [
            'AcfController' => [AcfController::class, [
                'GET /acf/(?P<type>field-groups|post-types|taxonomies|options-pages)' => [
                    'list_objects',
                    [
                        'type' => self::ACF_TYPE,
                    ],
                ],
                'POST /acf/(?P<type>field-groups|post-types|taxonomies|options-pages)' => [
                    'upsert_object',
                    [
                        'type' => self::ACF_TYPE,
                    ],
                ],
                'POST /acf/normalize/(?P<type>field-groups|post-types|taxonomies|options-pages)' => [
                    'normalize_objects',
                    [
                        'type' => self::ACF_TYPE,
                    ],
                ],
                'GET /acf/(?P<type>field-groups|post-types|taxonomies|options-pages)/(?P<key>[A-Za-z0-9_-]+)' => [
                    'get_object',
                    [
                        'type' => self::ACF_TYPE,
                        'key' => ['required' => true, 'type' => 'string', 'validate_callback' => self::CLOSURE],
                    ],
                ],
                'DELETE /acf/(?P<type>field-groups|post-types|taxonomies|options-pages)/(?P<key>[A-Za-z0-9_-]+)' => [
                    'delete_object',
                    [
                        'type' => self::ACF_TYPE,
                        'key' => ['required' => true, 'type' => 'string', 'validate_callback' => self::CLOSURE],
                    ],
                ],
            ],],
            'NotificationsController' => [NotificationsController::class, ['GET /notifications' => ['get_notifications', []]]],
            'ApiFilesController' => [ApiFilesController::class, [
                'GET /api-files' => ['list_files', []],
                'PUT /api-files' => [
                    'push_file',
                    [
                        'filename' => ['required' => true, 'validate_callback' => self::CLOSURE],
                        'content' => ['required' => true, 'type' => 'string'],
                        'expectedRevision' => ['required' => false, 'type' => 'string'],
                    ],
                ],
                'DELETE /api-files' => ['delete_file', ['filename' => ['required' => true, 'validate_callback' => self::CLOSURE]]],
                'POST /api-files/batch' => [
                    'push_batch',
                    ['files' => ['required' => false, 'type' => 'array'], 'prune' => ['required' => false, 'type' => 'array']],
                ],
            ],],
            'ApiNamespaceController' => [ApiNamespaceController::class, [
                'GET /api-namespace' => ['get_namespace', []],
                'PUT /api-namespace' => [
                    'update_namespace',
                    [
                        'namespace' => ['required' => true, 'validate_callback' => self::CLOSURE],
                        'prune' => ['type' => 'array', 'items' => ['type' => 'string'], 'default' => []],
                        'restore' => ['type' => 'boolean', 'default' => false],
                    ],
                ],
            ],],
            'AppsController' => [AppsController::class, [
                'GET /apps' => ['list_apps', []],
                'GET /apps/diagnostics' => ['get_diagnostics', []],
                'GET /apps/(?P<name>[a-z0-9][a-z0-9-]*)/manifest' => ['get_manifest', []],
                'GET /apps/(?P<name>[a-z0-9][a-z0-9-]*)/asset' => ['get_asset', ['path' => ['required' => true, 'type' => 'string']]],
                'PUT /apps/(?P<name>[a-z0-9][a-z0-9-]*)/assets' => [
                    'put_asset',
                    [
                        'path' => ['required' => true, 'type' => 'string'],
                        'content' => ['required' => true, 'type' => 'string'],
                        'encoding' => ['required' => false, 'type' => 'string', 'default' => 'base64'],
                    ],
                ],
                'POST /apps/(?P<name>[a-z0-9][a-z0-9-]*)/commit' => ['commit', []],
                'DELETE /apps/(?P<name>[a-z0-9][a-z0-9-]*)' => ['delete_app', []],
            ],],
            'BlockFilesController' => [BlockFilesController::class, [
                'GET /block-files' => ['list_blocks', []],
                'PUT /block-files' => [
                    'push_block',
                    ['slug' => ['required' => true, 'type' => 'string'], 'files' => ['required' => true, 'type' => 'object']],
                ],
                'DELETE /block-files' => ['delete_block', ['slug' => ['required' => true, 'type' => 'string']]],
            ],],
            'CapabilitiesController' => [CapabilitiesController::class, ['GET /capabilities' => ['get_capabilities', []]]],
            'ComposerController' => [ComposerController::class, [
                'POST /composer/require' => [
                    'require_package',
                    [
                        'package' => [
                            'required' => true,
                            'type' => 'string',
                            'validate_callback' => self::CLOSURE,
                            'sanitize_callback' => 'sanitize_text_field',
                        ],
                        'version' => [
                            'required' => false,
                            'default' => '*',
                            'type' => 'string',
                            'validate_callback' => self::CLOSURE,
                            'sanitize_callback' => 'sanitize_text_field',
                        ],
                    ],
                ],
                'POST /composer/remove' => [
                    'remove_package',
                    [
                        'package' => [
                            'required' => true,
                            'type' => 'string',
                            'validate_callback' => self::CLOSURE,
                            'sanitize_callback' => 'sanitize_text_field',
                        ],
                    ],
                ],
                'GET /composer/versions' => [
                    'get_versions',
                    [
                        'package' => [
                            'required' => true,
                            'type' => 'string',
                            'validate_callback' => self::CLOSURE,
                            'sanitize_callback' => 'sanitize_text_field',
                        ],
                    ],
                ],
                'GET /composer/installed' => ['get_installed', []],
                'POST /composer/repair' => ['repair', []],
                'GET /composer/diagnostics' => ['get_diagnostics', []],
                'GET /composer/outdated' => ['get_outdated', []],
                'GET /composer/audit' => ['get_audit', []],
                'GET /composer/json' => ['get_json', []],
                'GET /composer/lock' => ['get_lock', []],
                'POST /composer/sync' => [
                    'sync',
                    [
                        'intent' => ['required' => true, 'type' => 'object'],
                        'lock' => [
                            'required' => false,
                            'type' => ['string', 'null'],
                            'validate_callback' => [ComposerController::class, 'validateLockArg'],
                        ],
                        'force' => ['required' => false, 'type' => 'boolean', 'default' => false],
                    ],
                ],
            ],],
            'FormController' => [FormController::class, [
                'GET /forms' => ['list_forms', []],
                'POST /forms' => ['create_form', []],
                'GET /forms/(?P<id>\\d+)' => [
                    'get_form',
                    ['id' => ['required' => true, 'sanitize_callback' => 'absint', 'validate_callback' => self::CLOSURE]],
                ],
                'PUT /forms/(?P<id>\\d+)' => [
                    'update_form',
                    ['id' => ['required' => true, 'sanitize_callback' => 'absint', 'validate_callback' => self::CLOSURE]],
                ],
                'DELETE /forms/(?P<id>\\d+)' => [
                    'delete_form',
                    ['id' => ['required' => true, 'sanitize_callback' => 'absint', 'validate_callback' => self::CLOSURE]],
                ],
            ],],
            'LogsController' => [LogsController::class, [
                'GET /logs' => ['read', []],
                'GET /performance' => [
                    'performance',
                    [
                        'since' => ['type' => 'string', 'pattern' => '^[0-9]+s?$'],
                        'endpoint' => ['type' => 'string'],
                        'loopress' => ['type' => 'boolean', 'default' => false],
                    ],
                ],
                'GET /logs/sample-rate' => [self::CLOSURE, []],
                'PUT /logs/sample-rate' => [
                    'updateSampleRate',
                    [
                        'sampleRate' => [
                            'required' => true,
                            'oneOf' => [['type' => 'number', 'minimum' => 0, 'maximum' => 1], ['type' => 'string', 'enum' => ['auto']]],
                        ],
                    ],
                ],
                'GET /logs/threshold' => [self::CLOSURE, []],
                'PUT /logs/threshold' => [
                    'updateThreshold',
                    [
                        'threshold' => [
                            'required' => true,
                            'oneOf' => [['type' => 'number', 'minimum' => 0], ['type' => 'string', 'enum' => ['off']]],
                        ],
                    ],
                ],
                'PUT /logs/debug' => ['updateDebug', ['enabled' => ['required' => true, 'type' => 'boolean']]],
            ],],
            'MenuController' => [MenuController::class, [
                'GET /menus' => ['list_menus', []],
                'POST /menus' => ['upsert_menu', []],
                'GET /menus/(?P<slug>[^/]+)' => ['get_menu', []],
                'DELETE /menus/(?P<slug>[^/]+)' => ['delete_menu', []],
                'GET /menu-locations' => ['get_locations', []],
                'PUT /menu-locations' => ['update_locations', []],
            ],],
            'OptionsController' => [OptionsController::class, [
                'GET /options' => ['list_options', []],
                'GET /options/(?P<name>[^/]+)' => ['get_option', []],
                'PUT /options/(?P<name>[^/]+)' => ['update_option', []],
                'DELETE /options/(?P<name>[^/]+)' => ['delete_option', []],
            ],],
            'ChildThemeController' => [ChildThemeController::class, [
                'GET /child-theme/files' => ['get_child_theme_files', []],
                'GET /child-theme' => ['get_child_theme', []],
                'PUT /child-theme' => [
                    'put_child_theme',
                    [
                        'templates' => [
                            'required' => true,
                            'type' => 'array',
                            'items' => [
                                'type' => 'object',
                                'required' => ['slug', 'html'],
                                'properties' => ['slug' => ['type' => 'string', 'pattern' => '^[a-z0-9_-]+(?![\\s\\S])'], 'html' => ['type' => 'string']],
                            ],
                        ],
                        'parts' => [
                            'required' => true,
                            'type' => 'array',
                            'items' => [
                                'type' => 'object',
                                'required' => ['slug', 'html'],
                                'properties' => ['slug' => ['type' => 'string', 'pattern' => '^[a-z0-9_-]+(?![\\s\\S])'], 'html' => ['type' => 'string']],
                            ],
                        ],
                        'style' => ['type' => 'string', 'default' => ''],
                        'blocks' => [
                            'type' => 'array',
                            'default' => [],
                            'items' => [
                                'type' => 'object',
                                'required' => ['name', 'css'],
                                'properties' => [
                                    'name' => ['type' => 'string', 'pattern' => '^[a-z][a-z0-9-]*/[a-z][a-z0-9-]*(?![\\s\\S])'],
                                    'css' => ['type' => 'string'],
                                ],
                            ],
                        ],
                        'assets' => [
                            'type' => 'array',
                            'default' => [],
                            'items' => [
                                'type' => 'object',
                                'required' => ['path', 'content'],
                                'properties' => [
                                    'path' => [
                                        'type' => 'string',
                                        'pattern' => '^assets/[A-Za-z0-9_-][A-Za-z0-9._-]*\\.(avif|eot|gif|jpe?g|otf|png|svg|ttf|webp|woff2?)(?![\\s\\S])',
                                    ],
                                    'content' => ['type' => 'string'],
                                ],
                            ],
                        ],
                        'expectedFiles' => ['type' => 'object', 'additionalProperties' => ['type' => 'string']],
                        'restoredFiles' => [
                            'type' => 'array',
                            'default' => [],
                            'items' => [
                                'type' => 'object',
                                'required' => ['path', 'content'],
                                'properties' => [
                                    'path' => ['type' => 'string', 'pattern' => ChildThemeController::FILE_PATH_PATTERN],
                                    'content' => ['type' => 'string'],
                                ],
                            ],
                        ],
                    ],
                ],
            ],],
            'PagesController' => [PagesController::class, [
                'GET /pages' => ['list_pages', []],
                'PUT /pages' => [
                    'put_page',
                    [
                        'slug' => ['required' => true, 'type' => 'string', 'pattern' => '^[a-z0-9]+(-[a-z0-9]+)*(?![\\s\\S])'],
                        'title' => ['required' => true, 'type' => 'string'],
                        'status' => ['required' => true, 'type' => 'string', 'enum' => ['draft', 'publish']],
                        'html' => ['required' => true, 'type' => 'string'],
                        'fullWidth' => ['required' => false, 'type' => 'boolean', 'default' => false],
                        'hideTitle' => ['required' => false, 'type' => 'boolean', 'default' => false],
                        'template' => ['required' => false, 'type' => 'string', 'default' => ''],
                        'adopt' => ['required' => false, 'type' => 'boolean', 'default' => false],
                        'restore' => ['required' => false, 'type' => 'boolean', 'default' => false],
                        'content' => ['required' => false, 'type' => 'string', 'default' => ''],
                        'expectedRevision' => ['required' => false, 'type' => 'string'],
                    ],
                ],
                'GET /pages/(?P<slug>[a-z0-9]+(?:-[a-z0-9]+)*)' => ['get_page', []],
                'DELETE /pages/(?P<slug>[a-z0-9]+(?:-[a-z0-9]+)*)' => ['trash_page', []],
                'GET /page-takeovers' => ['list_unmanaged_pages', ['slugs' => ['required' => true, 'type' => 'string']]],
                'POST /pages/(?P<slug>[a-z0-9]+(?:-[a-z0-9]+)*)/release' => [
                    'release_page',
                    [
                        'title' => ['required' => true, 'type' => 'string'],
                        'status' => ['required' => true, 'type' => 'string'],
                        'content' => ['required' => true, 'type' => 'string'],
                        'template' => ['required' => false, 'type' => 'string', 'default' => ''],
                    ],
                ],
            ],],
            'DeclaredTypesController' => [DeclaredTypesController::class, [
                'GET /post-types' => ['list_items', []],
                'POST /post-types' => ['upsert_item', []],
                'GET /post-types/(?P<slug>[^/]+)' => ['get_item', []],
                'DELETE /post-types/(?P<slug>[^/]+)' => ['delete_item', []],
                'GET /registered-post-types' => ['list_registered', []],
            ],],
            'PushesController' => [PushesController::class, [
                'GET /pushes' => ['summary', []],
                'POST /pushes' => [
                    'record',
                    [
                        'resource' => [
                            'required' => true,
                            'type' => 'string',
                            'enum' => [
                                'acf:push',
                                'menu:push',
                                'cpt:push',
                                'taxonomy:push',
                                'meta:push',
                                'role:push',
                                'option:push',
                                'form:push',
                                'theme:style:push',
                            ],
                        ],
                    ],
                ],
            ],],
            'SentryConsentController' => [SentryConsentController::class, [
                'GET /sentry/consent' => ['get_consent', []],
                'PUT /sentry/consent' => ['update_consent', ['enabled' => ['required' => true, 'type' => 'boolean']]],
            ],],
            'SettingsController' => [SettingsController::class, ['DELETE /settings' => ['reset', []]]],
            'SiteTokenController' => [SiteTokenController::class, [
                'GET /site-report' => ['get_state', []],
                'PUT /site-report' => ['connect', ['token' => ['required' => true, 'type' => 'string']]],
                'DELETE /site-report' => ['disconnect', []],
            ],],
            'SnapshotsController' => [SnapshotsController::class, [
                'GET /snapshots' => ['list', ['resource' => ['type' => 'string', 'pattern' => '^[a-z0-9:_-]{1,64}$']]],
                'POST /snapshots' => ['store', ['resource' => ['type' => 'string', 'pattern' => '^[a-z0-9:_-]{1,64}$', 'required' => true]]],
                'DELETE /snapshots' => ['clear', ['resource' => ['type' => 'string', 'pattern' => '^[a-z0-9:_-]{1,64}$']]],
                'GET /snapshots/(?P<id>\\d+)' => ['show', []],
            ],],
            'ThemeController' => [ThemeController::class, ['POST /theme/activate' => ['activate', ['stylesheet' => ['required' => true, 'type' => 'string']]]]],
            'UpdateController' => [UpdateController::class, ['GET /update' => ['get_status', []], 'POST /update/check' => ['check_now', []]]],
            'UsageStatsController' => [UsageStatsController::class, [
                'GET /usage-stats/consent' => ['get_consent', []],
                'PUT /usage-stats/consent' => ['update_consent', ['enabled' => ['required' => true, 'type' => 'boolean']]],
            ],],
        ];
    }

    /** @param array<string, array{string, array<mixed>}> $contract */
    #[DataProvider('contracts')]
    public function test_routes_keep_their_callbacks_and_argument_rules(string $name, array $contract): void
    {
        $controller = $this->controller($name);

        $this->assertSame($contract, array_map(
            fn(array $handler): array => [
                $this->callbackName($handler['callback'] ?? null, $controller),
                $this->withoutClosures($handler['args'] ?? []),
            ],
            $this->register($controller),
        ));
    }

    /** @param array<string, array{string, array<mixed>}> $contract */
    #[DataProvider('contracts')]
    public function test_every_route_is_closed_to_a_user_without_the_capability(string $name, array $contract): void
    {
        Functions\when('is_multisite')->justReturn(false);
        Functions\when('wp_is_file_mod_allowed')->justReturn(true);
        Functions\when('wp_get_environment_type')->justReturn('local');

        // Activating a theme asks for WordPress's own capability for it.
        $required = $name === ThemeController::class ? 'switch_themes' : 'manage_options';
        $handlers = $this->register($this->controller($name));

        $this->assertSame(array_keys($contract), array_keys($handlers));
        foreach ($handlers as $route => $handler) {
            $check = $handler['permission_callback'] ?? null;
            $this->assertIsCallable($check, $route);
            Functions\when('current_user_can')->alias(static fn(string $capability): bool => $capability === $required);
            $this->assertTrue($check(), "{$route} must allow {$required}");
            Functions\when('current_user_can')->alias(static fn(string $capability): bool => $capability !== $required);
            $this->assertFalse($check(), "{$route} must refuse every other capability");
        }
    }

    /** @return array<string, array<mixed>> "METHOD route" => what register_rest_route() got for it */
    private function register(object $controller): array
    {
        $handlers = [];
        Functions\when('apply_filters')->alias(static fn(string $hook, mixed $value = null): mixed => $value);
        Functions\when('register_rest_route')->alias(function (string $restNamespace, string $route, array $args) use (&$handlers): bool {
            $this->assertSame('loopress/v1', $restNamespace);
            foreach (array_is_list($args) ? $args : [$args] as $handler) {
                $this->assertIsArray($handler);
                $this->assertIsString($handler['methods'] ?? null);
                $handlers["{$handler['methods']} {$route}"] = $handler;
            }

            return true;
        });

        $register = [$controller, 'register_routes'];
        $this->assertIsCallable($register);
        $register();

        return $handlers;
    }

    // A callback WordPress cannot call answers every request with a 500.
    private function callbackName(mixed $callback, object $controller): string
    {
        $this->assertIsCallable($callback);
        if ($callback instanceof \Closure) {
            return self::CLOSURE;
        }

        $this->assertIsArray($callback);
        $this->assertSame($controller, $callback[0]);

        return $callback[1];
    }

    private function withoutClosures(mixed $value): mixed
    {
        if (is_array($value)) {
            // The description is documentation, nothing reads it.
            return array_map($this->withoutClosures(...), array_diff_key($value, ['description' => true]));
        }

        return $value instanceof \Closure ? self::CLOSURE : $value;
    }

    private function controller(string $name): object
    {
        if ($name === AppsController::class) {
            return new AppsController($this->createStub(AppsDirectory::class), $this->createStub(AppStore::class), $this->createStub(AppsDiagnostics::class));
        }
        if ($name === ApiFilesController::class) {
            return new ApiFilesController($this->createStub(ApiDirectory::class));
        }
        if ($name === DeclaredTypesController::class) {
            return new DeclaredTypesController($this->createStub(PostTypeService::class), 'post-types', 'Post type');
        }

        // Registering a route reads none of the other controllers' dependencies.
        $this->assertTrue(class_exists($name));

        return (new \ReflectionClass($name))->newInstanceWithoutConstructor();
    }
}
