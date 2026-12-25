<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Pages\RestApi;

use Brain\Monkey\Functions;
use Loopress\Pages\ManagedPage;
use Loopress\Pages\RestApi\PagesController;
use Loopress\Shared\Narrow;
use Loopress\Tests\Stubs\FakeLockWpdb;
use Loopress\Tests\Stubs\RestRequest;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Tests\Unit\DigsIntoArrays;
use WP_Post;

class PagesControllerTest extends BrainMonkeyTestCase
{
    use DigsIntoArrays;

    private PagesController $controller;

    /** @var array<int, array{name: string, status: string, managed: bool, html: string, desired?: string, fullWidth?: bool, hideTitle?: bool, template?: string}> */
    private array $pages = [];

    // What wp_unique_post_slug() answers for a given slug; unlisted slugs are free.
    /** @var array<string, string> */
    private array $takenSlugs = [];

    /** @var array<int, array{fn: string, postarr: array<string, mixed>}> */
    private array $writes = [];
    private FakeLockWpdb $wpdb;

    /** @var int[] nav_menu_item ids that link to a page */
    private array $menuItems = [];

    /** @var string[] every call to wp_trash_post / wp_untrash_post / wp_delete_post, in order */
    private array $trashCalls = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->controller = new PagesController();

        // put_page()'s named lock: granted unless a test says otherwise, every query recorded.
        $this->wpdb      = new FakeLockWpdb();
        $GLOBALS['wpdb'] = $this->wpdb;

        Functions\when('wp_slash')->returnArg();
        Functions\when('is_wp_error')->justReturn(false);
        Functions\when('get_permalink')->alias(fn(WP_Post $post): string => "https://example.test/{$post->post_name}/");
        Functions\when('get_post_type')->alias(fn(int $id): string|false => isset($this->pages[$id]) ? 'page' : false);
        Functions\when('get_post_meta')->alias(function (int $id, string $key): string {
            $page = $this->pages[$id] ?? null;
            return match (true) {
                $page === null                       => '',
                $key === ManagedPage::MARKER_META     => $page['managed'] ? '1' : '',
                $key === ManagedPage::HTML_META       => $page['html'],
                $key === ManagedPage::FULL_WIDTH_META => ($page['fullWidth'] ?? false) ? '1' : '0',
                $key === ManagedPage::HIDE_TITLE_META => ($page['hideTitle'] ?? false) ? '1' : '0',
                default                              => '',
            };
        });
        Functions\when('get_post')->alias(function (int $id): ?WP_Post {
            $page = $this->pages[$id] ?? null;
            if ($page === null) {
                return null;
            }
            return new WP_Post((object) [
                'ID'          => $id,
                'post_name'   => $page['name'],
                'post_status' => $page['status'],
                'post_title'  => 'Title',
                'post_type'   => 'page',
            ]);
        });
        Functions\when('get_page_template_slug')->alias(fn(WP_Post $post): string => $this->pages[$post->ID]['template'] ?? '');
        Functions\when('get_posts')->alias(fn(array $args): array => $this->queryPages($args));
        Functions\when('wp_trash_post')->alias(function (int $id): WP_Post {
            $this->trashCalls[] = "trash:{$id}";
            $page               = $this->pages[$id];
            $this->pages[$id]   = ['name' => $page['name'] . '__trashed', 'status' => 'trash', 'desired' => $page['name']] + $page;
            return new WP_Post((object) ['ID' => $id, 'post_name' => $page['name'] . '__trashed', 'post_status' => 'trash', 'post_type' => 'page']);
        });
        Functions\when('wp_untrash_post')->alias(function (int $id): void {
            $this->trashCalls[] = "untrash:{$id}";
            $page           = $this->pages[$id];
            $page['name']   = $page['desired'] ?? $page['name'];
            $page['status'] = 'draft';
            unset($page['desired']);
            $this->pages[$id] = $page;
        });
        Functions\when('wp_delete_post')->alias(function (int $id): void {
            $this->trashCalls[] = "delete:{$id}";
        });
        Functions\when('wp_unique_post_slug')->alias(fn(string $slug): string => $this->takenSlugs[$slug] ?? $slug);
        Functions\when('wp_insert_post')->alias(function (array $postarr): int {
            $this->writes[] = ['fn' => 'insert', 'postarr' => array_filter($postarr, 'is_string', ARRAY_FILTER_USE_KEY)];
            $id             = 100;
            $this->pages[$id] = [
                'name'      => self::stringAt($postarr, 'post_name'),
                'status'    => self::stringAt($postarr, 'post_status'),
                'managed'   => true,
                'html'      => self::stringAt($postarr, 'meta_input', ManagedPage::HTML_META),
                'fullWidth' => self::stringAt($postarr, 'meta_input', ManagedPage::FULL_WIDTH_META) === '1',
                'hideTitle' => self::stringAt($postarr, 'meta_input', ManagedPage::HIDE_TITLE_META) === '1',
                'template'  => self::stringAt($postarr, 'page_template'),
            ];
            return $id;
        });
        Functions\when('wp_update_post')->alias(function (array $postarr): int {
            $id = self::at($postarr, 'ID');
            $this->assertIsInt($id);
            $this->writes[]   = ['fn' => 'update', 'postarr' => array_filter($postarr, 'is_string', ARRAY_FILTER_USE_KEY)];
            $this->pages[$id] = [
                'status'    => self::stringAt($postarr, 'post_status'),
                'html'      => self::stringAt($postarr, 'meta_input', ManagedPage::HTML_META),
                'fullWidth' => self::stringAt($postarr, 'meta_input', ManagedPage::FULL_WIDTH_META) === '1',
                'hideTitle' => self::stringAt($postarr, 'meta_input', ManagedPage::HIDE_TITLE_META) === '1',
                'template'  => self::stringAt($postarr, 'page_template'),
            ] + $this->pages[$id];

            return $id;
        });
    }

    protected function tearDown(): void
    {
        unset($GLOBALS['wpdb']);
        parent::tearDown();
    }

    /**
     * @param array<mixed> $args
     * @return int[]
     */
    private function queryPages(array $args): array
    {
        if (($args['post_type'] ?? '') === 'nav_menu_item') {
            return $this->menuItems;
        }

        $ids = [];
        foreach ($this->pages as $id => $page) {
            $isTrash = $page['status'] === 'trash';
            if (($args['post_status'] === 'trash') !== $isTrash) {
                continue;
            }
            if (isset($args['name']) && $page['name'] !== $args['name']) {
                continue;
            }
            if (isset($args['meta_key']) && !$page['managed']) {
                continue;
            }
            if (isset($args['meta_query']) && (!$page['managed'] || ($page['desired'] ?? null) !== self::at($args, 'meta_query', 0, 'value'))) {
                continue;
            }
            $ids[] = $id;
        }
        return $ids;
    }

    private function put(
        string $slug,
        string $html = '<h1>Hi</h1>',
        string $status = 'draft',
        bool $fullWidth = false,
        bool $hideTitle = false,
        string $template = '',
        bool $adopt = false,
    ): \WP_REST_Response {
        return $this->controller->put_page(RestRequest::with([
            'slug'      => $slug,
            'title'     => 'About',
            'status'    => $status,
            'html'      => $html,
            'fullWidth' => $fullWidth,
            'hideTitle' => $hideTitle,
            'template'  => $template,
            'adopt'     => $adopt,
        ]));
    }

    public function test_creates_a_new_page_with_empty_post_content_and_the_html_in_meta(): void
    {
        $response = $this->put('about', '<h1>Hi</h1>');

        $this->assertSame(201, $response->status);
        $this->assertSame('insert', $this->writes[0]['fn']);
        $postarr = $this->writes[0]['postarr'];
        $this->assertSame('', $postarr['post_content']);
        $this->assertSame('about', $postarr['post_name']);
        $this->assertSame('draft', $postarr['post_status']);
        $this->assertSame(
            ['_loopress_page' => '1', '_loopress_page_html' => '<h1>Hi</h1>', '_loopress_page_full_width' => '0', '_loopress_page_hide_title' => '0'],
            $postarr['meta_input']
        );
        $this->assertSame('<h1>Hi</h1>', self::at($response->get_data(), 'html'));
    }

    public function test_stores_full_width_and_hide_title_as_meta(): void
    {
        $response = $this->put('about', '<h1>Hi</h1>', 'draft', true, true);

        $postarr = $this->writes[0]['postarr'];
        $this->assertSame('1', self::at($postarr, 'meta_input', '_loopress_page_full_width'));
        $this->assertSame('1', self::at($postarr, 'meta_input', '_loopress_page_hide_title'));
        $this->assertTrue(self::at($response->get_data(), 'fullWidth'));
        $this->assertTrue(self::at($response->get_data(), 'hideTitle'));
    }

    public function test_stores_the_page_template(): void
    {
        Functions\when('wp_get_theme')->justReturn(self::theme(['page-no-title' => 'No title']));

        $response = $this->put('about', '<h1>Hi</h1>', 'draft', false, false, 'page-no-title');

        $this->assertSame('page-no-title', $this->writes[0]['postarr']['page_template']);
        $this->assertSame('page-no-title', self::at($response->get_data(), 'template'));
    }

    public function test_updates_an_existing_managed_page_in_place(): void
    {
        $this->pages[7] = ['name' => 'about', 'status' => 'publish', 'managed' => true, 'html' => 'old'];

        Functions\expect('wp_save_post_revision')->never();

        $response = $this->put('about', 'new', 'draft');

        $this->assertSame(200, $response->status);
        $this->assertSame('update', $this->writes[0]['fn']);
        $this->assertSame(7, $this->writes[0]['postarr']['ID']);
        $this->assertSame('draft', self::at($response->get_data(), 'status'));
    }

    public function test_refuses_a_page_not_managed_by_loopress_without_writing(): void
    {
        $this->pages[7] = ['name' => 'about', 'status' => 'publish', 'managed' => false, 'html' => ''];

        $response = $this->put('about');

        $this->assertSame(409, $response->status);
        $this->assertStringContainsString('not managed by Loopress', self::stringAt($response->get_data(), 'error'));
        $this->assertSame('loopress_page_not_managed', self::at($response->get_data(), 'code'));
        $this->assertSame([], $this->writes);
    }

    public function test_adopt_takes_over_a_page_not_managed_by_loopress_saving_a_revision_first(): void
    {
        $this->pages[7] = ['name' => 'about', 'status' => 'publish', 'managed' => false, 'html' => ''];
        Functions\expect('wp_save_post_revision')->once()->with(7)->andReturnUsing(function (): int {
            $this->assertSame([], $this->writes);
            return 8;
        });

        $response = $this->put('about', '<h1>Hi</h1>', 'publish', adopt: true);

        $this->assertSame(200, $response->status);
        $this->assertSame('update', $this->writes[0]['fn']);
        $postarr = $this->writes[0]['postarr'];
        $this->assertSame(7, $postarr['ID']);
        $this->assertSame('1', self::at($postarr, 'meta_input', '_loopress_page'));
        $this->assertSame('', $postarr['post_content']);
    }

    public function test_refuses_a_trashed_managed_page_and_asks_to_restore_it(): void
    {
        $this->pages[7] = ['name' => 'about__trashed', 'status' => 'trash', 'managed' => true, 'html' => '', 'desired' => 'about'];

        $response = $this->put('about');

        $this->assertSame(409, $response->status);
        $this->assertStringContainsString('Restore it', self::stringAt($response->get_data(), 'error'));
        $this->assertSame([], $this->writes);
    }

    public function test_refuses_a_slug_wordpress_would_rename(): void
    {
        $this->takenSlugs['about'] = 'about-2';

        $response = $this->put('about');

        $this->assertSame(409, $response->status);
        $this->assertStringContainsString('already taken', self::stringAt($response->get_data(), 'error'));
        $this->assertSame([], $this->writes);
    }

    public function test_refuses_html_over_the_per_page_limit(): void
    {
        $response = $this->put('about', str_repeat('a', 512 * 1024 + 1));

        $this->assertSame(413, $response->status);
        $this->assertStringContainsString('loopress_max_file_bytes', self::stringAt($response->get_data(), 'error'));
        $this->assertSame([], $this->writes);
    }

    public function test_refuses_a_push_that_would_exceed_the_total_limit(): void
    {
        for ($i = 1; $i <= 16; $i++) {
            $this->pages[$i] = ['name' => "p{$i}", 'status' => 'publish', 'managed' => true, 'html' => str_repeat('a', 512 * 1024)];
        }

        $response = $this->put('about', 'x');

        $this->assertSame(413, $response->status);
        $this->assertStringContainsString('loopress_max_files_total_bytes', self::stringAt($response->get_data(), 'error'));
    }

    /** @param array<string, string> $templates */
    private static function theme(array $templates, string $directory = '/nonexistent'): object
    {
        return new readonly class($templates, $directory) {
            /** @param array<string, string> $templates */
            public function __construct(private array $templates, private string $directory) {}

            public function exists(): bool
            {
                return true;
            }

            /** @return array<string, string> */
            public function get_page_templates(mixed $post = null, string $type = 'page'): array
            {
                return $this->templates;
            }

            public function get_stylesheet(): string
            {
                return 'twentytwentyfive-loopress';
            }

            public function get_stylesheet_directory(): string
            {
                return $this->directory;
            }
        };
    }

    public function test_answers_422_with_the_offered_templates_when_the_theme_does_not_have_the_template(): void
    {
        Functions\when('get_stylesheet')->justReturn('twentytwentyfive');
        Functions\when('wp_get_theme')->alias(static function (string $stylesheet = ''): object {
            if ($stylesheet === '') {
                return self::theme(['templates/blank.php' => 'Blank']);
            }

            return self::theme(['templates/landing.php' => 'Landing']);
        });

        $response = $this->put('about', 'x', template: 'templates/landing.php');

        $this->assertSame(422, $response->status);
        $error = self::stringAt($response->get_data(), 'error');
        $this->assertStringContainsString('templates/blank.php', $error);
        $this->assertMatchesRegularExpression('/lps theme activate [\w-]+`/', $error);
        $this->assertSame('invalid_page_template', self::stringAt($response->get_data(), 'code'));
        // wp_insert_post() would create the page before refusing its template.
        $this->assertSame([], $this->writes);
    }

    public function test_leaves_an_existing_page_untouched_when_its_new_template_is_unknown(): void
    {
        $this->pages[7] = ['name' => 'about', 'status' => 'draft', 'managed' => true, 'html' => '<p>Old</p>'];
        Functions\when('get_stylesheet')->justReturn('twentytwentyfive');
        Functions\when('wp_get_theme')->justReturn(self::theme(['templates/blank.php' => 'Blank']));

        $response = $this->put('about', '<p>New</p>', 'publish', template: 'landing');

        $this->assertSame(422, $response->status);
        $this->assertSame([], $this->writes);
    }

    public function test_checks_the_template_against_the_page_as_it_will_be_written(): void
    {
        $this->pages[7] = ['name' => 'about', 'status' => 'draft', 'managed' => true, 'html' => '<p>Old</p>'];
        // A theme_page_templates filter offering "landing" to published pages only.
        $theme = new class() {
            /** @return array<string, string> */
            public function get_page_templates(mixed $post = null, string $type = 'page'): array
            {
                return $post instanceof WP_Post && $post->post_status === 'publish' ? ['landing' => 'Landing'] : [];
            }
        };
        Functions\when('wp_get_theme')->justReturn($theme);

        $response = $this->put('about', '<p>New</p>', 'publish', template: 'landing');

        $this->assertSame(200, $response->status);
    }

    public function test_accepts_the_default_template_without_asking_the_theme(): void
    {
        $response = $this->put('about', template: 'default');

        $this->assertSame(201, $response->status);
    }

    public function test_names_the_inactive_child_when_it_holds_the_block_template_as_an_html_file(): void
    {
        $directory = sys_get_temp_dir() . '/lps-child-' . uniqid();
        mkdir($directory . '/templates', 0777, true);
        file_put_contents($directory . '/templates/landing.html', '<!-- wp:post-content /-->');
        Functions\when('get_stylesheet')->justReturn('twentytwentyfive');
        // The child's get_page_templates() is empty: WordPress builds block entries from the active theme.
        Functions\when('wp_get_theme')->alias(static fn(): object => self::theme([], $directory));

        $response = $this->put('about', 'x', template: 'landing');

        unlink($directory . '/templates/landing.html');
        rmdir($directory . '/templates');
        rmdir($directory);
        $this->assertSame(422, $response->status);
        $this->assertMatchesRegularExpression('/lps theme activate [\w-]+`/', self::stringAt($response->get_data(), 'error'));
    }

    public function test_holds_a_named_lock_around_the_push_and_releases_it(): void
    {
        $this->put('about');

        $this->assertSame([
            "SELECT GET_LOCK('wp_loopress_pages_put', 10)",
            "SELECT RELEASE_LOCK('wp_loopress_pages_put')",
        ], $this->wpdb->queries);
    }

    public function test_answers_503_without_writing_when_another_push_holds_the_lock(): void
    {
        $this->wpdb->lockResult = '0';

        $response = $this->put('about');

        $this->assertSame(503, $response->status);
        $this->assertSame([], $this->writes);
    }

    /** @param array<string, mixed> $options */
    private function withReadingOptions(array &$options): void
    {
        Functions\when('get_option')->alias(static function (string $name) use (&$options): mixed {
            return $options[$name] ?? false;
        });
        Functions\when('update_option')->alias(static function (string $name, mixed $value) use (&$options): bool {
            $options[$name] = $value;
            return true;
        });
    }

    public function test_publishing_home_makes_it_the_front_page_replacing_the_previous_one(): void
    {
        $options = ['show_on_front' => 'page', 'page_on_front' => 42];
        $this->withReadingOptions($options);

        $response = $this->put('home', '<h1>Home</h1>', 'publish');

        $this->assertSame(201, $response->status);
        $this->assertSame(['show_on_front' => 'page', 'page_on_front' => 100], $options);
        $this->assertSame('set', self::at($response->get_data(), 'frontPage'));
    }

    public function test_the_push_response_links_to_the_site_root_once_home_is_the_front_page(): void
    {
        $options = ['show_on_front' => 'posts', 'page_on_front' => 0];
        $this->withReadingOptions($options);
        // get_permalink() mirrors WordPress: the front page's permalink is the site root.
        Functions\when('get_permalink')->alias(static function (WP_Post $post) use (&$options): string {
            return $options['show_on_front'] === 'page' && Narrow::int($options['page_on_front']) === $post->ID
                ? 'https://example.test/'
                : "https://example.test/{$post->post_name}/";
        });

        $response = $this->put('home', '<h1>Home</h1>', 'publish');

        $this->assertSame('https://example.test/', self::at($response->get_data(), 'link'));
    }

    public function test_repushing_the_published_front_page_leaves_the_reading_settings_alone(): void
    {
        $this->pages[7] = ['name' => 'home', 'status' => 'publish', 'managed' => true, 'html' => 'old'];
        $options        = ['show_on_front' => 'page', 'page_on_front' => '7'];
        $this->withReadingOptions($options);
        Functions\expect('update_option')->never();

        $response = $this->put('home', 'new', 'publish');

        $this->assertArrayNotHasKey('frontPage', self::arrayAt($response->get_data()));
    }

    public function test_a_draft_home_never_becomes_the_front_page(): void
    {
        $options = ['show_on_front' => 'posts', 'page_on_front' => 0];
        $this->withReadingOptions($options);

        $response = $this->put('home', '<h1>Home</h1>', 'draft');

        $this->assertSame(['show_on_front' => 'posts', 'page_on_front' => 0], $options);
        $this->assertArrayNotHasKey('frontPage', self::arrayAt($response->get_data()));
    }

    public function test_switching_the_front_page_back_to_draft_reverts_to_the_latest_posts(): void
    {
        $this->pages[7] = ['name' => 'home', 'status' => 'publish', 'managed' => true, 'html' => 'old'];
        $options        = ['show_on_front' => 'page', 'page_on_front' => '7'];
        $this->withReadingOptions($options);

        $response = $this->put('home', 'new', 'draft');

        $this->assertSame(['show_on_front' => 'posts', 'page_on_front' => 0], $options);
        $this->assertSame('unset', self::at($response->get_data(), 'frontPage'));
    }

    public function test_publishing_any_other_slug_never_touches_the_front_page(): void
    {
        Functions\expect('update_option')->never();

        $response = $this->put('about', '<h1>Hi</h1>', 'publish');

        $this->assertArrayNotHasKey('frontPage', self::arrayAt($response->get_data()));
    }

    public function test_lists_only_managed_pages(): void
    {
        $this->pages[1] = ['name' => 'about', 'status' => 'publish', 'managed' => true, 'html' => '<p>a</p>'];
        $this->pages[2] = ['name' => 'contact', 'status' => 'publish', 'managed' => false, 'html' => ''];

        $data = $this->controller->list_pages()->get_data();

        $this->assertSame([[
            'slug'      => 'about',
            'title'     => 'Title',
            'status'    => 'publish',
            'link'      => 'https://example.test/about/',
            'html'      => '<p>a</p>',
            'fullWidth' => false,
            'hideTitle' => false,
            'template'  => '',
        ],], $data);
    }

    private function rmRequest(string $slug): \WP_REST_Request
    {
        return RestRequest::with(['slug' => $slug], "/loopress/v1/pages/{$slug}");
    }

    public function test_rm_trashes_the_managed_page_and_never_deletes_it(): void
    {
        $options = [];
        $this->withReadingOptions($options);
        $this->pages[5] = ['name' => 'about', 'status' => 'publish', 'managed' => true, 'html' => '<p>a</p>'];

        $response = $this->controller->trash_page($this->rmRequest('about'));

        $this->assertSame(200, $response->status);
        $this->assertSame(['trash:5'], $this->trashCalls);
        $this->assertSame('about', self::stringAt($response->get_data(), 'slug'));
    }

    public function test_a_trashed_page_leaves_the_managed_set(): void
    {
        $options = [];
        $this->withReadingOptions($options);
        $this->pages[5] = ['name' => 'about', 'status' => 'publish', 'managed' => true, 'html' => '<p>a</p>'];

        $this->controller->trash_page($this->rmRequest('about'));

        $this->assertSame([], $this->controller->list_pages()->get_data());
    }

    public function test_rm_refuses_a_page_loopress_does_not_manage(): void
    {
        $this->pages[5] = ['name' => 'about', 'status' => 'publish', 'managed' => false, 'html' => ''];

        $response = $this->controller->trash_page($this->rmRequest('about'));

        $this->assertSame(404, $response->status);
        $this->assertSame('Page not found', self::stringAt($response->get_data(), 'error'));
        $this->assertSame([], $this->trashCalls);
    }

    public function test_rm_refuses_a_missing_page(): void
    {
        $this->assertSame(404, $this->controller->trash_page($this->rmRequest('nope'))->status);
        $this->assertSame(404, $this->controller->get_page($this->rmRequest('nope'))->status);
    }

    public function test_get_page_lists_what_points_at_it_without_trashing(): void
    {
        $options = ['show_on_front' => 'page', 'page_on_front' => 5, 'page_for_posts' => 5];
        $this->withReadingOptions($options);
        $this->menuItems = [31, 32];
        $this->pages[5]  = ['name' => 'about', 'status' => 'publish', 'managed' => true, 'html' => '<p>a</p>'];

        $references = self::at($this->controller->get_page($this->rmRequest('about'))->get_data(), 'references');

        $this->assertIsArray($references);
        $this->assertCount(3, $references);
        $this->assertStringContainsString('front page', self::stringAt($references, 0));
        $this->assertStringContainsString('posts page', self::stringAt($references, 1));
        $this->assertStringContainsString('2 menu item(s)', self::stringAt($references, 2));
        $this->assertSame([], $this->trashCalls);
    }

    public function test_a_push_with_restore_untrashes_the_page_then_rewrites_it(): void
    {
        $options = [];
        $this->withReadingOptions($options);
        $this->pages[5] = ['name' => 'about__trashed', 'status' => 'trash', 'managed' => true, 'html' => '<p>old</p>', 'desired' => 'about'];

        $response = $this->controller->put_page(RestRequest::with([
            'slug' => 'about', 'title' => 'About', 'status' => 'publish', 'html' => '<p>back</p>', 'adopt' => true, 'restore' => true,
        ]));

        $this->assertSame(200, $response->status);
        $this->assertSame(['untrash:5'], $this->trashCalls);
        $this->assertSame('update', $this->writes[0]['fn']);
        $this->assertSame(5, self::at($this->writes[0]['postarr'], 'ID'));
        $this->assertSame('<p>back</p>', self::at($this->writes[0]['postarr'], 'meta_input', ManagedPage::HTML_META));
    }

    public function test_slug_pattern_refuses_a_final_line_break(): void
    {
        $routes = [];
        Functions\when('register_rest_route')->alias(
            static function (string $restNamespace, string $route, array $args) use (&$routes): bool {
                $routes[$route] = $args;

                return true;
            },
        );

        $this->controller->register_routes();
        $pattern = self::stringAt($routes, '/pages', 1, 'args', 'slug', 'pattern');

        $this->assertSame(1, preg_match("#{$pattern}#u", 'about-us'));
        $this->assertSame(0, preg_match("#{$pattern}#u", "about-us\n"));
    }
}
