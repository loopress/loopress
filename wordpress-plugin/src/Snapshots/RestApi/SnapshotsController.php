<?php

declare(strict_types=1);

namespace Loopress\Snapshots\RestApi;

use Loopress\Infrastructure\Narrow;
use Loopress\RestApi\RequiresManageOptionsCapability;
use Loopress\Snapshots\SnapshotStore;
use Loopress\Snapshots\SnapshotTooLargeException;
use WP_REST_Request;
use WP_REST_Response;

/**
 * The CLI stores the snapshot it builds around a push here, lists the last ones of a resource and
 * reads one back (rollback, outside-edit guard). Admin capability only: an option snapshot can
 * hold a key that was replaced.
 */
final readonly class SnapshotsController
{
    use RequiresManageOptionsCapability;

    // A write is one insert and one prune; a lock held longer than this means something is stuck.
    private const LOCK_TIMEOUT_SECONDS = 10;

    private const RESOURCE_PATTERN = '^[a-z0-9:_-]{1,64}$';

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

        return new WP_REST_Response(['snapshots' => $this->store->list(is_string($resource) ? $resource : null)], 200);
    }

    public function show(WP_REST_Request $request): WP_REST_Response
    {
        $snapshot = $this->store->find(Narrow::int($request->get_param('id')));

        return $snapshot === null
            ? new WP_REST_Response(['error' => 'Snapshot not found'], 404)
            : new WP_REST_Response($snapshot, 200);
    }

    public function store(WP_REST_Request $request): WP_REST_Response
    {
        $body = $request->get_json_params();
        $body = is_array($body) ? $body : [];

        // The before and after states are objects (maps), never lists or scalars.
        $before  = $body['before'] ?? null;
        $after   = $body['after'] ?? null;
        $payload = $body['payload'] ?? null;
        if (!is_array($before) || !is_array($after) || ($payload !== null && !is_array($payload))) {
            return new WP_REST_Response(['error' => 'before and after (objects) are required, payload must be an object'], 400);
        }

        return $this->locked(function () use ($request, $before, $after, $payload): WP_REST_Response {
            try {
                return new WP_REST_Response($this->store->add(
                    Narrow::string($request->get_param('resource')),
                    $before,
                    $after,
                    $payload,
                ), 201);
            } catch (SnapshotTooLargeException $e) {
                return new WP_REST_Response(['error' => sprintf('Snapshot too large (%d bytes, limit %d)', $e->size, SnapshotStore::MAX_BYTES)], 413);
            } catch (\RuntimeException $e) {
                return new WP_REST_Response(['error' => $e->getMessage()], 500);
            }
        });
    }

    public function clear(WP_REST_Request $request): WP_REST_Response
    {
        $resource = $request->get_param('resource');

        return $this->locked(function () use ($resource): WP_REST_Response {
            try {
                return new WP_REST_Response(['deleted' => $this->store->clear(is_string($resource) ? $resource : null)], 200);
            } catch (\RuntimeException $e) {
                return new WP_REST_Response(['error' => $e->getMessage()], 500);
            }
        });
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
