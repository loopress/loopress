<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Pages\RestApi;

use Brain\Monkey\Functions;
use Loopress\Pages\ManagedPage;
use Loopress\Pages\PageTakeover;
use Loopress\Pages\RestApi\PagesController;
use Loopress\Shared\Narrow;
use Loopress\Shared\Revision;
use Loopress\Tests\Stubs\FakeLockWpdb;
use Loopress\Tests\Stubs\RestRequest;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Tests\Unit\DigsIntoArrays;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunInSeparateProcess;
use WP_Post;

class PagesControllerTest extends BrainMonkeyTestCase
{
    use DigsIntoArrays;

    private PagesController $controller;

    /** @var array<int, array{name: string, status: string, managed: bool, html: string, title?: string, content?: string, desired?: string, fullWidth?: bool, hideTitle?: bool, template?: string}> */
    private array $pages = [];

    // What wp_unique_post_slug() answers for a given slug; unlisted slugs are free.
    /** @var array<string, string> */
    private array $takenSlugs = [];

    /** @var array<int, array{fn: string, postarr: array<string, mixed>}> */
    private array $writes = [];
    private FakeLockWpdb $wpdb;

    /** @var list<array<mixed>> what each get_posts() asked for, in order */
    private array $queries = [];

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
                'post_title'  => $page['title'] ?? 'Title',
                'post_type'   => 'page',
                'post_content' => $page['content'] ?? '',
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
        $this->queries[] = $args;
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
        ?string $expectedRevision = null,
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
        ] + ($expectedRevision === null ? [] : ['expectedRevision' => $expectedRevision])));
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

        Functions\when('get_option')->alias(static fn(string $name): mixed => ['show_on_front' => 'page', 'page_on_front' => '7'][$name] ?? null);

        $response = $this->put('about', '<h1>Hi</h1>', 'publish', adopt: true);

        $this->assertSame(200, $response->status);
        $this->assertSame('update', $this->writes[0]['fn']);
        $record = self::at($this->writes[0]['postarr'], 'meta_input', PageTakeover::META);
        $this->assertSame(['revision' => Revision::of(['title' => 'Title', 'status' => 'publish', 'content' => '', 'template' => '']), 'showOnFront' => 'page', 'pageOnFront' => 7], $record);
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
    private static function theme(array $templates, string $directory = '/nonexistent', bool $exists = true): object
    {
        return new readonly class($templates, $directory, $exists) {
            /** @param array<string, string> $templates */
            public function __construct(private array $templates, private string $directory, private bool $exists) {}

            public function exists(): bool
            {
                return $this->exists;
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

    public function test_repushing_an_unchanged_home_restores_the_front_page_without_writing_the_page(): void
    {
        $this->pages[7] = ['name' => 'home', 'status' => 'publish', 'managed' => true, 'html' => '<p>hi</p>', 'title' => 'About'];
        $options        = ['show_on_front' => 'posts', 'page_on_front' => 0];
        $this->withReadingOptions($options);

        $response = $this->put('home', html: '<p>hi</p>', status: 'publish');

        $this->assertSame([], $this->writes);
        $this->assertSame(['show_on_front' => 'page', 'page_on_front' => 7], $options);
        $this->assertSame('set', self::at($response->get_data(), 'frontPage'));
    }

    /** @return array<string, array{string, string, int}> */
    public static function repushedTemplates(): array
    {
        return [
            'no header keeps the stored template'   => ['', 'templates/blank.php', 0],
            'default on a page with no template'    => ['default', '', 0],
            'default resets a page with a template' => ['default', 'templates/blank.php', 1],
        ];
    }

    #[DataProvider('repushedTemplates')]
    public function test_writes_a_repushed_page_only_when_its_template_would_change(string $template, string $stored, int $writes): void
    {
        $this->pages[7] = ['name' => 'about', 'status' => 'draft', 'managed' => true, 'html' => '<p>hi</p>', 'title' => 'About', 'template' => $stored];

        $this->put('about', html: '<p>hi</p>', template: $template);

        $this->assertCount($writes, $this->writes);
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

        $response = $this->controller->list_pages();

        $this->assertSame(200, $response->status);
        $pages = $response->get_data();
        $this->assertMatchesRegularExpression('/^[0-9a-f]{64}$/', self::stringAt($pages, 0, 'revision'));
        $this->assertSame([[
            'slug'      => 'about',
            'title'     => 'Title',
            'status'    => 'publish',
            'link'      => 'https://example.test/about/',
            'html'      => '<p>a</p>',
            'content'   => '',
            'fullWidth' => false,
            'hideTitle' => false,
            'template'  => '',
            'revision'  => self::at($pages, 0, 'revision'),
        ],], $pages);
    }

    public function test_the_revision_tells_a_change_of_the_page_from_a_change_of_its_link(): void
    {
        $this->pages[1] = ['name' => 'about', 'status' => 'publish', 'managed' => true, 'html' => '<p>a</p>'];
        $revision       = self::at($this->controller->list_pages()->get_data(), 0, 'revision');

        Functions\when('get_permalink')->justReturn('https://example.test/?page_id=1');
        $this->assertSame($revision, self::at($this->controller->list_pages()->get_data(), 0, 'revision'));

        $this->pages[1]['content'] = 'typed elsewhere';
        $this->assertNotSame($revision, self::at($this->controller->list_pages()->get_data(), 0, 'revision'));
    }

    public function test_lists_the_unmanaged_pages_at_the_given_slugs_only(): void
    {
        $this->pages[1] = ['name' => 'about', 'status' => 'publish', 'managed' => true, 'html' => '<p>a</p>'];
        $this->pages[2] = ['name' => 'contact', 'status' => 'private', 'managed' => false, 'html' => '', 'content' => 'Call', 'template' => 'wide'];
        $this->pages[3] = ['name' => 'team', 'status' => 'publish', 'managed' => false, 'html' => ''];

        $pages = $this->controller->list_unmanaged_pages(RestRequest::with(['slugs' => 'about,contact,contact,missing']))->get_data();

        $this->assertIsArray($pages);
        $this->assertCount(1, $pages);
        $page = self::at($pages, 0);
        $this->assertIsArray($page);
        unset($page['revision']);
        $this->assertSame(['slug' => 'contact', 'title' => 'Title', 'status' => 'private', 'content' => 'Call', 'template' => 'wide'], $page);
    }

    // Read, changed or not since, then pushed with the revision that was read.
    public function test_a_page_changed_since_it_was_read_is_not_overwritten(): void
    {
        $this->pages[1] = ['name' => 'about', 'status' => 'publish', 'managed' => true, 'html' => '<p>a</p>'];
        $this->pages[2] = ['name' => 'contact', 'status' => 'publish', 'managed' => false, 'html' => '', 'content' => 'Call'];
        Functions\when('get_option')->justReturn('posts');
        Functions\when('wp_save_post_revision')->justReturn(8);
        $managed   = self::stringAt($this->controller->list_pages()->get_data(), 0, 'revision');
        $unmanaged = self::stringAt($this->controller->list_unmanaged_pages(RestRequest::with(['slugs' => 'contact']))->get_data(), 0, 'revision');

        $before                    = $this->pages;
        $this->pages[1]['content'] = 'edited';
        $this->pages[2]['content'] = 'edited';
        $this->assertSame(412, $this->put('about', expectedRevision: $managed)->status);
        $this->assertSame(412, $this->put('contact', adopt: true, expectedRevision: $unmanaged)->status);
        // Created since the push read the site, or deleted.
        $this->assertSame(412, $this->put('about', expectedRevision: '')->status);
        $this->assertSame(412, $this->put('gone', expectedRevision: $managed)->status);
        $this->assertSame([], $this->writes);

        $this->pages = $before;
        $this->assertSame(200, $this->put('about', expectedRevision: $managed)->status);
        $this->assertSame(200, $this->put('contact', adopt: true, expectedRevision: $unmanaged)->status);
        $this->assertSame(201, $this->put('new', expectedRevision: '')->status);
    }

    public function test_releasing_a_page_that_is_not_there_is_a_404(): void
    {
        $response = $this->controller->release_page(RestRequest::with(['slug' => 'gone', 'title' => '', 'status' => 'publish', 'content' => '', 'template' => '']));

        $this->assertSame(404, $response->status);
        $this->assertSame(['error' => 'Page not found'], $response->get_data());
    }

    public function test_a_page_no_push_took_over_is_not_released(): void
    {
        $this->pages[1] = ['name' => 'about', 'status' => 'publish', 'managed' => true, 'html' => '<p>a</p>'];

        $response = $this->controller->release_page(RestRequest::with(['slug' => 'about', 'title' => 'Title', 'status' => 'publish', 'content' => '', 'template' => '']));

        $this->assertSame(412, $response->status);
        $this->assertSame([], $this->writes);
    }

    // A push blanks post_content: the CLI must see it to stop before it does.
    public function test_lists_the_post_content_written_outside_loopress(): void
    {
        $this->pages[1] = ['name' => 'about', 'status' => 'publish', 'managed' => true, 'html' => '<p>a</p>', 'content' => 'typed elsewhere'];

        $this->assertSame('typed elsewhere', self::at($this->controller->list_pages()->get_data(), 0, 'content'));
    }

    #[DataProvider('postContentWrites')]
    public function test_only_a_rollback_writes_post_content(bool $restore, string $expected): void
    {
        $options = [];
        $this->withReadingOptions($options);
        $this->pages[5] = ['name' => 'about', 'status' => 'publish', 'managed' => true, 'html' => '<p>a</p>'];

        $this->controller->put_page(RestRequest::with([
            'slug' => 'about', 'title' => 'About', 'status' => 'publish', 'html' => '<p>b</p>', 'content' => 'typed elsewhere', 'restore' => $restore,
        ]));

        $this->assertSame($expected, self::at($this->writes[0]['postarr'], 'post_content'));
    }

    /** @return array<string, array{bool, string}> */
    public static function postContentWrites(): array
    {
        return ['a push blanks it' => [false, ''], 'a rollback puts it back' => [true, 'typed elsewhere']];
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

        $response   = $this->controller->get_page($this->rmRequest('about'));
        $references = self::at($response->get_data(), 'references');

        $this->assertSame(200, $response->status);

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

    // ── which pages a push finds ─────────────────────────────────────────────

    // Every page of the site, whatever its status but the trash: a page missed here is created twice.
    public function test_a_push_looks_for_the_page_by_slug_in_every_status_and_in_the_trash(): void
    {
        $this->put('about');

        $this->assertSame([
            [
                'post_type'   => 'page',
                'post_status' => 'trash',
                'numberposts' => 1,
                'fields'      => 'ids',
                'meta_query'  => [
                    ['key' => '_wp_desired_post_slug', 'value' => 'about'],
                    ['key' => ManagedPage::MARKER_META, 'value' => '1'],
                ],
            ],
            ['post_type' => 'page', 'post_status' => 'any', 'name' => 'about', 'numberposts' => 1, 'fields' => 'ids'],
            [
                'post_type'   => 'page',
                'post_status' => 'any',
                'numberposts' => -1,
                'fields'      => 'ids',
                'orderby'     => 'name',
                'order'       => 'ASC',
                'meta_key'    => ManagedPage::MARKER_META,
                'meta_value'  => '1',
            ],
        ], $this->queries);
    }

    public function test_the_references_of_a_page_count_every_menu_item_that_links_to_it(): void
    {
        $options = [];
        $this->withReadingOptions($options);
        $this->pages[5] = ['name' => 'about', 'status' => 'publish', 'managed' => true, 'html' => ''];

        $this->controller->get_page($this->rmRequest('about'));

        $this->assertContains([
            'post_type'   => 'nav_menu_item',
            'post_status' => 'any',
            'numberposts' => -1,
            'fields'      => 'ids',
            'meta_query'  => [
                ['key' => '_menu_item_object_id', 'value' => '5'],
                ['key' => '_menu_item_type', 'value' => 'post_type'],
            ],
        ], $this->queries);
    }

    public function test_the_page_kept_from_an_older_front_page_setting_is_not_the_front_page(): void
    {
        // WordPress keeps page_on_front when the site goes back to showing its latest posts.
        $options = ['show_on_front' => 'posts', 'page_on_front' => 5];
        $this->withReadingOptions($options);
        $this->pages[5] = ['name' => 'about', 'status' => 'publish', 'managed' => true, 'html' => ''];

        $this->assertSame([], self::at($this->controller->get_page($this->rmRequest('about'))->get_data(), 'references'));
    }

    public function test_the_slug_is_checked_as_a_published_top_level_page_next_to_the_page_itself(): void
    {
        $asked = [];
        Functions\when('wp_unique_post_slug')->alias(static function (string $slug, int $id, string $status, string $type, int $parentId) use (&$asked): string {
            $asked[] = [$slug, $id, $status, $type, $parentId];
            return $slug;
        });
        $this->pages[7] = ['name' => 'contact', 'status' => 'draft', 'managed' => true, 'html' => ''];

        $this->put('about');
        $this->put('contact');

        $this->assertSame([['about', 0, 'publish', 'page', 0], ['contact', 7, 'publish', 'page', 0]], $asked);
    }

    // ── limits ───────────────────────────────────────────────────────────────

    public function test_accepts_a_page_of_exactly_both_limits(): void
    {
        for ($i = 1; $i <= 15; $i++) {
            $this->pages[$i] = ['name' => "p{$i}", 'status' => 'publish', 'managed' => true, 'html' => str_repeat('a', 512 * 1024)];
        }

        $this->assertSame(201, $this->put('about', str_repeat('a', 512 * 1024))->status);
    }

    public function test_a_permalink_wordpress_cannot_build_is_an_empty_link(): void
    {
        Functions\when('get_permalink')->justReturn(false);

        $this->assertSame('', self::at($this->put('about')->get_data(), 'link'));
    }

    // ── removing without a trash ─────────────────────────────────────────────

    /** @return array<string, array{int, int, list<string>}> days kept, status, trash calls */
    public static function trashSettings(): array
    {
        return [
            'no trash: WordPress would delete for good' => [0, 409, []],
            'a trash emptied every day'                 => [1, 200, ['trash:5']],
        ];
    }

    /** @param list<string> $calls */
    #[DataProvider('trashSettings')]
    #[RunInSeparateProcess]
    #[PreserveGlobalState(false)]
    public function test_rm_only_runs_when_the_page_can_be_restored(int $days, int $status, array $calls): void
    {
        define('EMPTY_TRASH_DAYS', $days);
        $options = [];
        $this->withReadingOptions($options);
        $this->pages[5] = ['name' => 'about', 'status' => 'publish', 'managed' => true, 'html' => '<p>a</p>'];

        $response = $this->controller->trash_page($this->rmRequest('about'));

        $this->assertSame($status, $response->status);
        $this->assertSame($calls, $this->trashCalls);
    }

    // ── the template of the active theme ─────────────────────────────────────

    public function test_a_new_page_asks_the_theme_for_its_templates_without_a_post(): void
    {
        // As WordPress does: a post it cannot load is offered no template.
        $theme = new class() {
            /** @return array<string, string> */
            public function get_page_templates(mixed $post = null, string $type = 'page'): array
            {
                return $post instanceof WP_Post ? [] : ['landing' => 'Landing'];
            }
        };
        Functions\when('wp_get_theme')->justReturn($theme);

        $this->assertSame(201, $this->put('about', template: 'landing')->status);
    }

    public function test_the_size_is_refused_before_the_template_is_looked_at(): void
    {
        for ($i = 1; $i <= 16; $i++) {
            $this->pages[$i] = ['name' => "p{$i}", 'status' => 'publish', 'managed' => true, 'html' => str_repeat('a', 512 * 1024)];
        }
        Functions\expect('wp_get_theme')->never();

        $this->assertSame(413, $this->put('about', 'x', template: 'landing')->status);
    }

    /** @return array<string, array{string, string, bool, bool}> template, file in the child, child exists, named */
    public static function templatesOfTheInactiveChild(): array
    {
        return [
            'the child has it'                      => ['landing', 'templates/landing.html', true, true],
            'under a name with a capital'           => ['Landing', 'templates/Landing.html', true, true],
            'the child has another one'             => ['landing', 'templates/other.html', true, false],
            'no child theme'                        => ['landing', 'templates/landing.html', false, false],
            'a path out of the templates folder'    => ['../landing', 'landing.html', true, false],
            'a name that no template file can have' => ['landing.old', 'templates/landing.old.html', true, false],
        ];
    }

    #[DataProvider('templatesOfTheInactiveChild')]
    public function test_names_the_inactive_child_only_when_it_has_the_template(string $template, string $file, bool $exists, bool $named): void
    {
        $directory = sys_get_temp_dir() . '/lps-child-' . uniqid();
        mkdir($directory . '/templates', 0777, true);
        file_put_contents("{$directory}/{$file}", '<!-- wp:post-content /-->');
        Functions\when('get_stylesheet')->justReturn('twentytwentyfive');
        $asked = [];
        Functions\when('wp_get_theme')->alias(static function (string $stylesheet = '') use (&$asked, $directory, $exists): object {
            $asked[$stylesheet] = true;

            return $stylesheet === '' ? self::theme(['blank' => 'Blank', 'wide' => 'Wide']) : self::theme([], $directory, $exists);
        });

        $error = self::stringAt($this->put('about', 'x', template: $template)->get_data(), 'error');

        unlink("{$directory}/{$file}");
        rmdir($directory . '/templates');
        rmdir($directory);
        $this->assertArrayHasKey('twentytwentyfive-loopress', $asked);
        $this->assertStringStartsWith("Page template \"{$template}\" is not offered by the active theme. Available templates: blank, wide.", $error);
        $this->assertSame($named, str_contains($error, 'It exists in the inactive Loopress child theme "twentytwentyfive-loopress"'));
    }
}
