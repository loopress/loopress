<?php

declare(strict_types=1);

namespace Loopress\Pages\RestApi;

use Loopress\Pages\ManagedPage;
use Loopress\Pages\PageNotFoundException;
use Loopress\Pages\PageTakeover;
use Loopress\Shared\AbstractFilesDirectory;
use Loopress\Shared\Filters;
use Loopress\Shared\Narrow;
use Loopress\Shared\NotFoundException;
use Loopress\Shared\RestApi\MapsServiceExceptions;
use Loopress\Shared\RestApi\RequiresManageOptionsCapability;
use Loopress\Shared\Revision;
use Loopress\Shared\StaleRevisionException;
use WP_Post;
use WP_REST_Request;
use WP_REST_Response;

/**
 * `lps page push`/`list`/`diff`/`rm`. A page's identity is its post_name (= the local file's slug),
 * never a copy of the slug in a meta. Every refusal in put_page() happens before any write, so
 * a rejected push leaves the site exactly as it was.
 * @psalm-api
 */
final class PagesController
{
    use MapsServiceExceptions;
    use RequiresManageOptionsCapability;

    // Mirrored in cli/src/utils/page-format.ts. Stricter than an api/ path segment on purpose:
    // wp_insert_post() runs post_name through sanitize_title(), which trims leading/trailing
    // hyphens and collapses repeated ones, so "-about" or "a--b" would be stored under another
    // slug than the file's and break the file/page identity.
    private const string SLUG_PATTERN = '^[a-z0-9]+(-[a-z0-9]+)*(?![\s\S])';

    // pages/home.html is the site's front page, not a /home/ page: once published, pushing it
    // points Settings > Reading at it, replacing whatever was there (the file is the source).
    private const string FRONT_PAGE_SLUG = 'home';

    // Label passed to the loopress_max_file_bytes / loopress_max_files_total_bytes filters,
    // alongside 'api' and 'hooks', so a site can tune pages separately.
    private const string SIZE_FILTER_SUBJECT = 'pages';

    // One page push is a handful of queries; a lock still held after this long means something
    // is stuck, better a clear 503 than a request hanging until PHP's own time limit.
    private const int LOCK_TIMEOUT_SECONDS = 10;

    public function register_routes(): void
    {
        register_rest_route('loopress/v1', '/pages', [
            [
                'methods'             => 'GET',
                'callback'            => [$this, 'list_pages'],
                'permission_callback' => $this->permissionCallback(),
            ],
            [
                'methods'             => 'PUT',
                'callback'            => [$this, 'put_page'],
                'permission_callback' => $this->permissionCallback(),
                'args'                => [
                    'slug'      => ['required' => true, 'type' => 'string', 'pattern' => self::SLUG_PATTERN],
                    'title'     => ['required' => true, 'type' => 'string'],
                    'status'    => ['required' => true, 'type' => 'string', 'enum' => ['draft', 'publish']],
                    'html'      => ['required' => true, 'type' => 'string'],
                    'fullWidth' => ['required' => false, 'type' => 'boolean', 'default' => false],
                    'hideTitle' => ['required' => false, 'type' => 'boolean', 'default' => false],
                    'template'  => ['required' => false, 'type' => 'string', 'default' => ''],
                    // `lps page push --overwrite`: take over a same-slug page made outside Loopress.
                    'adopt'     => ['required' => false, 'type' => 'boolean', 'default' => false],
                    // `lps page rollback`: bring a page trashed by `lps page rm` back first.
                    'restore'   => ['required' => false, 'type' => 'boolean', 'default' => false],
                    // Only with `restore`: the post_content the snapshot held, which a push blanks.
                    'content'   => ['required' => false, 'type' => 'string', 'default' => ''],
                    // The `revision` the page had when the push read it, '' when there was no page:
                    // a page changed since is not written.
                    'expectedRevision' => ['required' => false, 'type' => 'string'],
                ],
            ],
        ]);

        register_rest_route('loopress/v1', '/pages/(?P<slug>[a-z0-9]+(?:-[a-z0-9]+)*)', [
            [
                'methods'             => 'GET',
                'callback'            => [$this, 'get_page'],
                'permission_callback' => $this->permissionCallback(),
            ],
            [
                'methods'             => 'DELETE',
                'callback'            => [$this, 'trash_page'],
                'permission_callback' => $this->permissionCallback(),
            ],
        ]);

        // Pages Loopress does not manage, at the slugs a push is about to write: what it would take over.
        register_rest_route('loopress/v1', '/page-takeovers', [
            [
                'methods'             => 'GET',
                'callback'            => [$this, 'list_unmanaged_pages'],
                'permission_callback' => $this->permissionCallback(),
                'args'                => [
                    'slugs' => ['required' => true, 'type' => 'string'],
                ],
            ],
        ]);

        // `lps page rollback` of a takeover: the page goes back to what it was, no longer managed.
        register_rest_route('loopress/v1', '/pages/(?P<slug>[a-z0-9]+(?:-[a-z0-9]+)*)/release', [
            [
                'methods'             => 'POST',
                'callback'            => [$this, 'release_page'],
                'permission_callback' => $this->permissionCallback(),
                'args'                => [
                    'title'    => ['required' => true, 'type' => 'string'],
                    'status'   => ['required' => true, 'type' => 'string'],
                    'content'  => ['required' => true, 'type' => 'string'],
                    'template' => ['required' => false, 'type' => 'string', 'default' => ''],
                ],
            ],
        ]);
    }

    public function list_pages(): WP_REST_Response
    {
        $pages = array_map(fn(int $id): array => $this->toArray($id), $this->managedPageIds());

        return new WP_REST_Response($pages, 200);
    }

    public function list_unmanaged_pages(WP_REST_Request $request): WP_REST_Response
    {
        $pages = [];
        foreach (array_unique(explode(',', Narrow::string($request->get_param('slugs')))) as $slug) {
            $id   = $slug === '' ? null : $this->pageIdBySlug($slug);
            $post = $id === null || ManagedPage::isManaged($id) ? null : get_post($id);
            if ($post instanceof WP_Post) {
                $page    = PageTakeover::describe($post);
                $pages[] = ['slug' => $slug, 'revision' => Revision::of($page)] + $page;
            }
        }

        return new WP_REST_Response($pages, 200);
    }

    public function release_page(WP_REST_Request $request): WP_REST_Response
    {
        return $this->withPagesLock(fn(): WP_REST_Response => $this->mapServiceExceptions(function () use ($request): WP_REST_Response {
            $slug = Narrow::string($request->get_param('slug'));
            // A page that took the slug of a trashed one is not the page to give back: it has no
            // takeover record, so release() refuses it.
            $id = $this->pageIdBySlug($slug) ?? $this->trashedManagedPageId($slug) ?? throw new NotFoundException('Page not found');
            PageTakeover::release($id, [
                'title'    => Narrow::string($request->get_param('title')),
                'status'   => Narrow::string($request->get_param('status')),
                'content'  => Narrow::string($request->get_param('content')),
                'template' => Narrow::string($request->get_param('template')),
            ]);

            return new WP_REST_Response(['slug' => $slug], 200);
        }));
    }

    // One managed page, plus what points at it (Reading settings, menu items): `lps page rm`
    // shows it before trashing.
    public function get_page(WP_REST_Request $request): WP_REST_Response
    {
        return $this->withManagedPage($request, fn(int $id, array $data): WP_REST_Response => new WP_REST_Response($data, 200));
    }

    // Trashed, never deleted: the post ID, its menu items and SEO data come back on restore. The
    // trashed page leaves the managed listing (a trash status is not 'any'), and its marker meta
    // stays so a rollback can recognise it. WordPress itself resets the front page and posts
    // page settings when they point at a trashed page.
    public function trash_page(WP_REST_Request $request): WP_REST_Response
    {
        // Without a trash, wp_trash_post() deletes for good: nothing could be restored.
        if (defined('EMPTY_TRASH_DAYS') && EMPTY_TRASH_DAYS <= 0) {
            return $this->error(409, 'The WordPress trash is disabled (EMPTY_TRASH_DAYS is 0), so removing a page would delete it for good. Enable the trash first.');
        }

        // Same lock as a push: a push landing between the lookup and the trash would create a
        // second page next to the trashed one.
        return $this->withPagesLock(fn(): WP_REST_Response => $this->withManagedPage($request, function (int $id, array $data): WP_REST_Response {
            if (!wp_trash_post($id) instanceof WP_Post) {
                return $this->error(500, sprintf('WordPress could not move page "%s" to the trash.', $data['slug']));
            }

            return new WP_REST_Response($data, 200);
        }));
    }

    /**
     * @param callable(int, array{slug: string, title: string, status: string, link: string, html: string, content: string, fullWidth: bool, hideTitle: bool, template: string, revision: string, references: string[]}): WP_REST_Response $handle given the managed page's
     *        ID and its representation with its references, or a 404 when no managed page has the slug
     */
    private function withManagedPage(WP_REST_Request $request, callable $handle): WP_REST_Response
    {
        $id = $this->managedIdBySlug(Narrow::string($request->get_param('slug')));
        if ($id === null) {
            return $this->error(404, 'Page not found');
        }

        return $handle($id, $this->toArray($id) + ['references' => $this->references($id)]);
    }

    public function put_page(WP_REST_Request $request): WP_REST_Response
    {
        return $this->withPagesLock(fn(): WP_REST_Response => $this->mapServiceExceptions(fn(): WP_REST_Response => $this->upsert($request)));
    }

    /**
     * @param callable(): WP_REST_Response $run
     */
    private function withPagesLock(callable $run): WP_REST_Response
    {
        /** @var \wpdb $wpdb */
        global $wpdb;

        // Every check below is a read followed later by a write: two concurrent pushes of the
        // same new slug would both find it free, and since WordPress keeps duplicate slugs for
        // drafts, create two "about" pages the file/page identity can't tell apart. A MySQL
        // named lock serializes pushes across PHP processes and is released by MySQL itself if
        // the request dies. Scoped by table prefix so two sites sharing a database server never
        // wait on each other.
        $lock = $wpdb->prefix . 'loopress_pages_put';
        if ((string) $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, %d)', $lock, self::LOCK_TIMEOUT_SECONDS)) !== '1') {
            return $this->error(503, 'Another page push is still running on this site. Try again in a moment.');
        }

        try {
            return $run();
        } finally {
            $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $lock));
        }
    }

    private function upsert(WP_REST_Request $request): WP_REST_Response
    {
        $slug      = Narrow::string($request->get_param('slug'));
        $title     = Narrow::string($request->get_param('title'));
        $status    = Narrow::string($request->get_param('status'));
        $html      = Narrow::string($request->get_param('html'));
        $fullWidth = (bool) $request->get_param('fullWidth');
        $hideTitle = (bool) $request->get_param('hideTitle');
        $template  = Narrow::string($request->get_param('template'));

        $maxFileBytes = Filters::int('loopress_max_file_bytes', AbstractFilesDirectory::MAX_FILE_BYTES, self::SIZE_FILTER_SUBJECT);
        if (strlen($html) > $maxFileBytes) {
            return $this->error(413, sprintf(
                'Page "%s" is %d bytes, over the %d byte limit. Split it, or raise the loopress_max_file_bytes filter.',
                $slug,
                strlen($html),
                $maxFileBytes
            ));
        }

        $this->untrashForRollback($slug, (bool) $request->get_param('restore'));

        // Trashing renames post_name to "<slug>__trashed" and keeps the original in
        // _wp_desired_post_slug, so a trashed page is invisible to the 'name' lookup below and a
        // push would silently create a second page next to it.
        if ($this->trashedManagedPageId($slug) !== null) {
            return $this->error(409, sprintf(
                'Page "%s" is in the trash. Restore it manually in wp-admin before pushing it again.',
                $slug
            ));
        }

        // Taking over keeps the page's ID, so its menu items, links and SEO data keep working,
        // which deleting it in wp-admin and pushing a new one would break. The CLI recognizes
        // the `code` and asks before retrying with `adopt`.
        $existingId = $this->pageIdBySlug($slug);
        $adopting   = $existingId !== null && !ManagedPage::isManaged($existingId);
        if ($adopting && !(bool) $request->get_param('adopt')) {
            return $this->error(409, sprintf(
                'A page with slug "%s" already exists and is not managed by Loopress. Push with --overwrite to take it over, or rename the file.',
                $slug
            ), 'loopress_page_not_managed');
        }

        $this->assertUnchanged($slug, $existingId, $request->get_param('expectedRevision'));

        // wp_insert_post() would otherwise silently rename a taken slug ("about" -> "about-2")
        // and break the file/page identity. Always checked as 'publish': wp_unique_post_slug()
        // skips the check for drafts, which would only defer the rename to the day the page
        // gets published.
        if (wp_unique_post_slug($slug, $existingId ?? 0, 'publish', 'page', 0) !== $slug) {
            return $this->error(409, sprintf(
                'Slug "%s" is already taken on this site (another page, a media file, or a reserved WordPress slug). Rename the file.',
                $slug
            ));
        }

        $refusal = $this->refuseOverTotal($slug, $html, $existingId) ?? $this->refuseUnknownTemplate($template, new WP_Post((object) [
            'ID'            => $existingId ?? 0,
            'post_type'     => 'page',
            'post_name'     => $slug,
            'post_title'    => $title,
            'post_status'   => $status,
            'page_template' => $template,
        ]));
        if ($refusal !== null) {
            return $refusal;
        }

        // `home` is sent on every push for its Reading settings: rewriting a page that already
        // says the same would move its modified date (the sitemap's lastmod) for nothing.
        $expected = [
            'title'     => $title,
            'status'    => $status,
            'html'      => $html,
            'content'   => '',
            'fullWidth' => $fullWidth,
            'hideTitle' => $hideTitle,
        ];
        // The write leaves the stored template alone when given an empty one, and
        // get_page_template_slug() reads "default" back as ''.
        if ($template !== '') {
            $expected['template'] = $template === 'default' ? '' : $template;
        }
        if ($existingId !== null && !$adopting && !(bool) $request->get_param('restore') && $this->holds($existingId, $expected)) {
            return $this->pushed($existingId, $slug, $status, false);
        }

        $postarr = [
            'post_type'     => 'page',
            'post_name'     => $slug,
            'post_title'    => $title,
            'post_status'   => $status,
            'post_content'  => (bool) $request->get_param('restore') ? Narrow::string($request->get_param('content')) : '',
            // Checked above against the active theme's page templates, custom ones from the
            // Loopress child theme included. wp_insert_post() checks it again, after its write.
            'page_template' => $template,
            'meta_input'    => [
                ManagedPage::MARKER_META     => '1',
                ManagedPage::HTML_META       => $html,
                ManagedPage::FULL_WIDTH_META => $fullWidth ? '1' : '0',
                ManagedPage::HIDE_TITLE_META => $hideTitle ? '1' : '0',
            ],
        ];

        // Taking over blanks post_content like any managed page (search, RSS and SEO plugins
        // still read it), so its original content is kept as a revision first. A no-op when the
        // latest revision already matches, or when the site disables revisions.
        $original = $adopting ? get_post($existingId) : null;
        if ($original instanceof WP_Post) {
            wp_save_post_revision($original->ID);
            $postarr['meta_input'][PageTakeover::META] = PageTakeover::record($original);
        }

        // wp_slash(): both functions, and update_post_meta() behind meta_input, unslash their
        // input. Without it every backslash in the pushed HTML (inline JS, a regex) is lost.
        $result = $existingId === null
            ? wp_insert_post(wp_slash($postarr), true)
            : wp_update_post(wp_slash($postarr + ['ID' => $existingId]), true);

        if (is_wp_error($result)) {
            return $this->writeFailure($result, $template);
        }

        return $this->pushed((int) $result, $slug, $status, $existingId === null);
    }

    /** @param array<string, bool|string> $fields */
    private function holds(int $id, array $fields): bool
    {
        $held = $this->fields($id);
        foreach ($fields as $name => $value) {
            if ($held[$name] !== $value) {
                return false;
            }
        }

        return true;
    }

    private function pushed(int $id, string $slug, string $status, bool $created): WP_REST_Response
    {
        // Reading settings synced before toArray(): get_permalink() answers the site root only
        // once this page is the front page, and /home/ again once it no longer is.
        $frontPage = $slug === self::FRONT_PAGE_SLUG ? $this->syncFrontPage($id, $status) : null;
        $data      = $this->toArray($id);
        if ($frontPage !== null) {
            PageTakeover::noteFrontPage($id, $frontPage);
            $data['frontPage'] = $frontPage;
        }

        return new WP_REST_Response($data, $created ? 201 : 200);
    }

    // Under the pages lock, right before the write: what a push read when it started is what it overwrites.
    private function assertUnchanged(string $slug, ?int $id, mixed $expectedRevision): void
    {
        $expected = Revision::expected($expectedRevision);
        if ($expected === null) {
            return;
        }

        $post    = $id === null ? null : get_post($id);
        $current = match (true) {
            !$post instanceof WP_Post           => '',
            ManagedPage::isManaged($post->ID)   => $this->toArray($post->ID)['revision'],
            default                             => Revision::of(PageTakeover::describe($post)),
        };
        if (!Revision::matches($current, $expected)) {
            throw new StaleRevisionException(sprintf('Page "%s" changed on WordPress since it was last read.', $slug));
        }
    }

    // Returns what changed on the Reading settings, null when nothing did. Only a published page
    // becomes the front page: a draft one would show visitors an empty home. Going back to draft
    // while it is the front page reverts to the latest posts, the same reset WordPress itself
    // applies when a front page is trashed (_reset_front_page_settings_for_post()).
    /** @return 'set'|'unset'|null */
    private function syncFrontPage(int $id, string $status): ?string
    {
        $isFrontPage = get_option('show_on_front') === 'page' && Narrow::int(get_option('page_on_front')) === $id;

        if ($status === 'publish' && !$isFrontPage) {
            update_option('show_on_front', 'page');
            update_option('page_on_front', $id);
            return 'set';
        }

        if ($status !== 'publish' && $isFrontPage) {
            update_option('show_on_front', 'posts');
            update_option('page_on_front', 0);
            return 'unset';
        }

        return null;
    }

    /** @return int[] */
    private function managedPageIds(): array
    {
        return array_map('intval', get_posts([
            'post_type'   => 'page',
            'post_status' => 'any',
            'numberposts' => -1,
            'fields'      => 'ids',
            'orderby'     => 'name',
            'order'       => 'ASC',
            'meta_key'    => ManagedPage::MARKER_META, // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_meta_key -- one marker meta key on pages only, the managed-page lookup
            'meta_value'  => '1', // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_meta_value -- one marker meta key on pages only, the managed-page lookup
        ]));
    }

    // A rollback of `lps page rm`: untrash first, the push then rewrites the page from the snapshot.
    private function untrashForRollback(string $slug, bool $restore): void
    {
        $trashedId = $restore ? $this->trashedManagedPageId($slug) : null;
        if ($trashedId !== null) {
            wp_untrash_post($trashedId);
        }
    }

    private function managedIdBySlug(string $slug): ?int
    {
        $id = $this->pageIdBySlug($slug);

        return $id !== null && ManagedPage::isManaged($id) ? $id : null;
    }

    /** @return string[] what still points at the page, as sentences for the CLI to warn with */
    private function references(int $id): array
    {
        $found = [];
        if (get_option('show_on_front') === 'page' && Narrow::int(get_option('page_on_front')) === $id) {
            $found[] = 'it is the site front page (Settings > Reading)';
        }
        if (Narrow::int(get_option('page_for_posts')) === $id) {
            $found[] = 'it is the posts page (Settings > Reading)';
        }

        $items = get_posts([
            'post_type'   => 'nav_menu_item',
            'post_status' => 'any',
            'numberposts' => -1,
            'fields'      => 'ids',
            'meta_query'  => [ // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_meta_query -- menu items pointing at one page, read on a removal only
                ['key' => '_menu_item_object_id', 'value' => (string) $id],
                ['key' => '_menu_item_type', 'value' => 'post_type'],
            ],
        ]);
        if ($items !== []) {
            $found[] = sprintf('%d menu item(s) link to it', count($items));
        }

        return $found;
    }

    private function pageIdBySlug(string $slug): ?int
    {
        $ids = get_posts([
            'post_type'   => 'page',
            'post_status' => 'any',
            'name'        => $slug,
            'numberposts' => 1,
            'fields'      => 'ids',
        ]);

        return $ids === [] ? null : (int) $ids[0];
    }

    private function trashedManagedPageId(string $slug): ?int
    {
        $ids = get_posts([
            'post_type'   => 'page',
            'post_status' => 'trash',
            'numberposts' => 1,
            'fields'      => 'ids',
            'meta_query'  => [ // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_meta_query -- one marker meta key on pages only, the managed-page lookup
                ['key' => '_wp_desired_post_slug', 'value' => $slug],
                ['key' => ManagedPage::MARKER_META, 'value' => '1'],
            ],
        ]);

        return $ids === [] ? null : (int) $ids[0];
    }

    private function otherPagesBytes(?int $excludeId): int
    {
        $total = 0;
        foreach ($this->managedPageIds() as $id) {
            if ($id !== $excludeId) {
                $total += strlen(Narrow::string(get_post_meta($id, ManagedPage::HTML_META, true)));
            }
        }

        return $total;
    }

    /** @return array{slug: string, title: string, status: string, link: string, html: string, content: string, fullWidth: bool, hideTitle: bool, template: string, revision: string} */
    private function toArray(int $id): array
    {
        $page = $this->fields($id);

        // Not the link: it changes with the site's permalinks, not with the page.
        return $page + ['revision' => Revision::of(['link' => ''] + $page)];
    }

    // The page without its revision: comparing a hash to pushed values reads as a timing attack to
    // Psalm's taint analysis.
    /** @return array{slug: string, title: string, status: string, link: string, html: string, content: string, fullWidth: bool, hideTitle: bool, template: string} */
    private function fields(int $id): array
    {
        $post = get_post($id);
        if (!$post instanceof WP_Post) {
            throw new PageNotFoundException(esc_html("Page {$id} not found"));
        }

        return [
            'slug'      => $post->post_name,
            'title'     => $post->post_title,
            'status'    => $post->post_status,
            'link'      => (string) get_permalink($post),
            'html'      => Narrow::string(get_post_meta($id, ManagedPage::HTML_META, true)),
            // Always blank after a push: anything here was written outside Loopress.
            'content'   => $post->post_content,
            'fullWidth' => get_post_meta($id, ManagedPage::FULL_WIDTH_META, true) === '1',
            'hideTitle' => get_post_meta($id, ManagedPage::HIDE_TITLE_META, true) === '1',
            'template'  => (string) get_page_template_slug($post),
        ];
    }

    private function refuseOverTotal(string $slug, string $html, ?int $existingId): ?WP_REST_Response
    {
        $maxTotalBytes = Filters::int('loopress_max_files_total_bytes', AbstractFilesDirectory::MAX_TOTAL_BYTES, self::SIZE_FILTER_SUBJECT);
        $totalBytes    = strlen($html) + $this->otherPagesBytes($existingId);
        if ($totalBytes <= $maxTotalBytes) {
            return null;
        }

        return $this->error(413, sprintf(
            'Pushing "%s" would bring managed pages to %d bytes, over the %d byte total limit. Raise the loopress_max_files_total_bytes filter.',
            $slug,
            $totalBytes,
            $maxTotalBytes
        ));
    }

    // wp_insert_post() checks page_template only after it has written the post, so an unknown
    // template would answer an error for a page it already created (or updated). Same check, made
    // first: the same "default" exception, the same list the active theme offers for the page as
    // it will be written (a theme_page_templates filter may depend on its status).
    private function refuseUnknownTemplate(string $template, WP_Post $prospective): ?WP_REST_Response
    {
        if ($template === '' || $template === 'default') {
            return null;
        }

        // get_page_templates() reloads the post by ID through get_post_type(): a page that does not
        // exist yet (ID 0) would be offered no template at all, so it is asked without a post.
        $offered = wp_get_theme()->get_page_templates($prospective->ID > 0 ? $prospective : null, 'page');

        return array_key_exists($template, $offered)
            ? null
            : $this->error(422, $this->invalidTemplateMessage($template), 'invalid_page_template');
    }

    // An unknown page template is the caller's mistake (422); anything else is the site's (500).
    private function writeFailure(\WP_Error $error, string $template): WP_REST_Response
    {
        if ($error->get_error_code() === 'invalid_page_template') {
            return $this->error(422, $this->invalidTemplateMessage($template), 'invalid_page_template');
        }

        return $this->error(500, $error->get_error_message());
    }

    // The templates the active theme offers, and the Loopress child when the template lives in it
    // but it is not the active theme (a child is only used once activated).
    private function invalidTemplateMessage(string $template): string
    {
        $offered = array_keys(wp_get_theme()->get_page_templates(null, 'page'));
        $message = sprintf(
            'Page template "%s" is not offered by the active theme. Available templates: %s.',
            $template,
            $offered === [] ? 'none' : implode(', ', array_map('strval', $offered))
        );

        $child = wp_get_theme(get_stylesheet() . '-loopress');
        // get_page_templates() lists only the active theme's block templates: the inactive child's
        // `templates/<slug>.html` files (how Loopress writes them) are read from disk.
        $inChild = $child->exists() && (
            array_key_exists($template, $child->get_page_templates(null, 'page'))
            || (preg_match('/^[a-z0-9_-]+$/i', $template) === 1 && is_file($child->get_stylesheet_directory() . "/templates/{$template}.html"))
        );
        if ($inChild) {
            $message .= sprintf(
                ' It exists in the inactive Loopress child theme "%s": set "activateChildTheme": true in loopress.json, or run `lps theme activate %s`.',
                $child->get_stylesheet(),
                $child->get_stylesheet()
            );
        }

        return $message;
    }

    /** @param int<100, 599> $status */
    private function error(int $status, string $message, ?string $code = null): WP_REST_Response
    {
        return new WP_REST_Response(['error' => $message] + ($code === null ? [] : ['code' => $code]), $status);
    }
}
