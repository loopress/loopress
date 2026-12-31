<?php

declare(strict_types=1);

namespace Loopress\Snapshots;

use Loopress\Shared\InvalidRequestException;
use Loopress\Shared\Narrow;
use Loopress\Shared\NotFoundException;
use Loopress\Shared\RestApi\MapsServiceExceptions;
use Loopress\Shared\RestApi\RequiresCodeCapability;
use Loopress\Shared\RestApi\RequiresManageOptionsCapability;
use Loopress\Shared\TooLargeException;
use WP_Error;
use WP_REST_Request;
use WP_REST_Response;

// phpcs:disable WordPress.Security.EscapeOutput.ExceptionNotEscaped -- JSON for the CLI, never HTML: esc_html() would print &quot; (see phpcs.xml.dist).

/**
 * The CLI stores the snapshot it builds around a push here, lists the last ones of a resource and
 * reads one back (rollback, outside-edit guard). Admin capability only: an option snapshot can
 * hold a key that was replaced. A snapshot of code also needs the capability its push needs, to
 * save it and to read it: a rollback writes what it holds with the rights of whoever runs it.
 * @psalm-api
 */
final readonly class SnapshotsController
{
    use MapsServiceExceptions;
    use RequiresCodeCapability;
    use RequiresManageOptionsCapability;

    // A write is one insert and one prune; a lock held longer than this means something is stuck.
    private const int LOCK_TIMEOUT_SECONDS = 10;

    private const string RESOURCE_PATTERN = '^[a-z0-9:_-]{1,64}$';

    // The CLI's snapshot names of the resources any site administrator can push. Every other one
    // counts as code (codePermissionCallback()), a resource added later included.
    private const array CONFIG_RESOURCES = ['acf', 'cpt', 'form', 'menu', 'meta', 'option', 'page', 'pattern', 'role', 'taxonomy', 'theme-style'];

    public function __construct(private SnapshotStore $store) {}

    public function register_routes(): void
    {
        $resource = ['type' => 'string', 'pattern' => self::RESOURCE_PATTERN];

        register_rest_route('loopress/v1', '/snapshots', [
            [
                'methods'             => 'GET',
                'callback'            => [$this, 'list'],
                'permission_callback' => $this->permissionCallback(),
                'args'                => ['resource' => $resource],
            ],
            [
                'methods'             => 'POST',
                'callback'            => [$this, 'store'],
                'permission_callback' => $this->permissionCallback(),
                'args'                => ['resource' => $resource + ['required' => true]],
            ],
            [
                'methods'             => 'DELETE',
                'callback'            => [$this, 'clear'],
                'permission_callback' => $this->permissionCallback(),
                'args'                => ['resource' => $resource],
            ],
        ]);

        register_rest_route('loopress/v1', '/snapshots/(?P<id>\d+)', [
            'methods'             => 'GET',
            'callback'            => [$this, 'show'],
            'permission_callback' => $this->permissionCallback(),
        ]);
    }

    public function list(WP_REST_Request $request): WP_REST_Response
    {
        $resource = $request->get_param('resource');
        if (!is_string($resource)) {
            return new WP_REST_Response(['snapshots' => $this->store->list(null)], 200);
        }

        return new WP_REST_Response(['snapshots' => $this->store->list($resource), 'missingSince' => $this->store->missingSince($resource)], 200);
    }

    public function show(WP_REST_Request $request): WP_REST_Response
    {
        return $this->mapServiceExceptions(function () use ($request): WP_REST_Response {
            $snapshot = $this->store->find(Narrow::int($request->get_param('id'))) ?? throw new NotFoundException('Snapshot not found');

            $refusal  = $this->refusal($snapshot['resource']);
            if ($refusal !== null) {
                return $refusal;
            }
            // Saved before this check existed, maybe by a site administrator.
            if ($this->isCode($snapshot['resource']) && is_multisite() && !$snapshot['byCodeAuthor']) {
                return new WP_REST_Response(['error' => 'Nothing tells that a super admin saved this snapshot of code, so it cannot be restored on a multisite network. Delete the snapshots of this resource with rollback --clear.'], 403);
            }
            unset($snapshot['byCodeAuthor']);

            return new WP_REST_Response($snapshot, 200);
        });
    }

    public function store(WP_REST_Request $request): WP_REST_Response
    {
        $refusal = $this->refusal(Narrow::string($request->get_param('resource')));
        if ($refusal !== null) {
            return $refusal;
        }

        return $this->mapServiceExceptions(function () use ($request): WP_REST_Response {
            $body = $request->get_json_params();
            $body = is_array($body) ? $body : [];

            // The CLI could not upload a snapshot. No lock: a busy one may be why it failed.
            if (($body['missing'] ?? null) === true) {
                $this->store->recordMissing(Narrow::string($request->get_param('resource')));

                return new WP_REST_Response(['missing' => true], 200);
            }

            // The before and after states are objects (maps), never lists or scalars.
            $before  = $body['before'] ?? null;
            $after   = $body['after'] ?? null;
            $payload = $body['payload'] ?? null;
            if (!is_array($before) || !is_array($after) || ($payload !== null && !is_array($payload))) {
                throw new InvalidRequestException('before and after (objects) are required, payload must be an object');
            }

            return $this->locked(function () use ($request, $before, $after, $payload): WP_REST_Response {
                try {
                    return new WP_REST_Response($this->store->add(Narrow::string($request->get_param('resource')), $before, $after, $payload, $this->codePermissionCallback()() === true), 201);
                } catch (SnapshotTooLargeException $e) {
                    throw new TooLargeException(sprintf('Snapshot too large (%d bytes, limit %d)', $e->size, SnapshotStore::MAX_BYTES), 0, $e);
                }
            });
        });
    }

    public function clear(WP_REST_Request $request): WP_REST_Response
    {
        $resource = $request->get_param('resource');

        return $this->mapServiceExceptions(fn(): WP_REST_Response => $this->locked(
            fn(): WP_REST_Response => new WP_REST_Response(['deleted' => $this->store->clear(is_string($resource) ? $resource : null)], 200),
        ));
    }

    private function isCode(string $kind): bool
    {
        return !in_array($kind, self::CONFIG_RESOURCES, true);
    }

    /** The 403 for a snapshot of code the current user could not push, null when they may use it. */
    private function refusal(string $kind): ?WP_REST_Response
    {
        if (!$this->isCode($kind)) {
            return null;
        }

        $allowed = $this->codePermissionCallback()();
        if ($allowed === true) {
            return null;
        }

        return new WP_REST_Response(['error' => $allowed instanceof WP_Error ? $allowed->get_error_message() : 'You cannot use a snapshot of code.'], 403);
    }

    /**
     * Writes prune the same rows: two pushes finishing together (two CI jobs on one site) take
     * turns. MySQL named lock scoped by table prefix, released by MySQL if the request dies, like
     * PushesController.
     *
     * @param callable(): WP_REST_Response $work
     */
    private function locked(callable $work): WP_REST_Response
    {
        /** @var \wpdb $wpdb */
        global $wpdb;

        $lock = $wpdb->prefix . 'loopress_snapshots_write';
        if ((string) $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, %d)', $lock, self::LOCK_TIMEOUT_SECONDS)) !== '1') {
            return new WP_REST_Response(['error' => 'Another snapshot is still being written on this site. Try again in a moment.'], 503);
        }

        try {
            return $work();
        } finally {
            $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $lock));
        }
    }
}
