<?php

declare(strict_types=1);

namespace Loopress\Logs;

use Loopress\Shared\RestApi\RequiresManageOptionsCapability;
use WP_REST_Request;
use WP_REST_Response;

/**
 * GET loopress/v1/logs: the log files PHP writes to on this site, and the last lines of one.
 *
 * The request only names a source (`debug`, `php`), never a path: the paths come from the
 * site's own configuration, so this endpoint can't be turned into a file reader. Only the end of
 * the file is read, a debug.log left on for months can weigh gigabytes. Server logs (access logs)
 * are not listed: PHP rarely may read them (open_basedir), and they aren't PHP's to find.
 * @psalm-api
 */
final class LogsController
{
    use RequiresManageOptionsCapability;

    private const int TAIL_BYTES = 512 * 1024;

    public function register_routes(): void
    {
        register_rest_route('loopress/v1', '/logs', [
            'methods'             => 'GET',
            'callback'            => [$this, 'read'],
            'permission_callback' => $this->permissionCallback(),
        ]);
    }

    public function read(WP_REST_Request $request): WP_REST_Response
    {
        $sources = $this->sources();
        $wanted  = $request->get_param('source');
        $source  = is_string($wanted) && isset($sources[$wanted]) ? $wanted : array_key_first($sources);

        return new WP_REST_Response([
            'sources' => array_map(
                static fn(string $id, string $path): array => ['id' => $id, 'path' => $path, 'size' => (int) filesize($path)],
                array_keys($sources),
                $sources,
            ),
            'source'  => $source,
            'lines'   => $source === null ? [] : $this->tail($sources[$source]),
            'profiling' => defined('LOOPRESS_PROFILE'),
        ], 200);
    }

    /**
     * Readable log files, by source id, the same file listed once.
     *
     * @return array<string, string>
     */
    public function sources(): array
    {
        // With WP_DEBUG_LOG on, WordPress points error_log at debug.log (wp_debug_mode()), its own
        // path included: the PHP log is that file then. The default debug.log is still listed for
        // when it is off, a file left from an earlier session is worth reading.
        $candidates = ['php' => (string) ini_get('error_log'), 'debug' => WP_CONTENT_DIR . '/debug.log'];

        $sources = [];
        $seen    = [];
        foreach ($candidates as $id => $path) {
            if ($path === '' || !is_file($path) || !is_readable($path)) {
                continue;
            }

            $real = (string) realpath($path);
            if (isset($seen[$real])) {
                continue;
            }

            $seen[$real]  = true;
            $sources[$id] = $path;
        }

        return $sources;
    }

    /** @return list<string> */
    public function tail(string $path): array
    {
        $size   = (int) filesize($path);
        $handle = fopen($path, 'rb'); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fopen -- reads only the end of a possibly huge file, WP_Filesystem has no seek
        if ($handle === false) {
            return [];
        }

        $offset = max(0, $size - self::TAIL_BYTES);
        fseek($handle, $offset);
        $content = (string) stream_get_contents($handle);
        fclose($handle); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fclose -- pairs the fopen() above

        $lines = explode("\n", rtrim($content, "\n"));
        if ($offset > 0) {
            array_shift($lines); // starts mid-line
        }

        return array_values(array_filter($lines, static fn(string $line): bool => $line !== ''));
    }
}
