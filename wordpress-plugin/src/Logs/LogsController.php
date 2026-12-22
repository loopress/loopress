<?php

declare(strict_types=1);

namespace Loopress\Logs;

use Loopress\Shared\Profiler;
use Loopress\Shared\RestApi\RequiresManageOptionsCapability;
use WP_REST_Request;
use WP_REST_Response;

/**
 * GET loopress/v1/logs: the log files PHP writes to on this site and the profile logs
 * (Shared\Profiler), and the last lines of one. Read by the Logs and Performance tabs.
 *
 * The request only names a source (`profile`, `sample`, `php`, `debug`), never a path: the paths come from the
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
        register_rest_route('loopress/v1', '/logs/sample-rate', [
            [
                'methods'             => 'GET',
                'callback'            => static fn(): WP_REST_Response => new WP_REST_Response(['sampleRate' => Profiler::sampleRate()], 200),
                'permission_callback' => $this->permissionCallback(),
            ],
            [
                'methods'             => 'PUT',
                'callback'            => [$this, 'updateSampleRate'],
                'permission_callback' => $this->permissionCallback(),
                'args'                => [
                    'sampleRate' => ['required' => true, 'type' => 'number', 'minimum' => 0, 'maximum' => 1],
                ],
            ],
        ]);
        register_rest_route('loopress/v1', '/logs/debug', [
            'methods'             => 'PUT',
            'callback'            => [$this, 'updateDebug'],
            'permission_callback' => $this->permissionCallback(),
            'args'                => [
                'enabled' => ['required' => true, 'type' => 'boolean'],
            ],
        ]);
    }

    public function updateDebug(WP_REST_Request $request): WP_REST_Response
    {
        $enabled = $request->get_param('enabled') === true;
        if ($enabled && Profiler::debugLocked()) {
            return new WP_REST_Response(['error' => 'SAVEQUERIES is already defined on this site, debug mode cannot change it.'], 409);
        }

        // 0 rather than deleted: a missing option costs a query on every request (AutoloadedOptions).
        update_option(Profiler::DEBUG_OPTION, $enabled ? time() + Profiler::DEBUG_SECONDS : 0, true);
        // Read back, as for the sample rate.
        if ((Profiler::debugUntil() !== null) !== $enabled) {
            return new WP_REST_Response(['error' => 'Could not save debug mode.'], 500);
        }

        return new WP_REST_Response($this->debug(), 200);
    }

    /** @return array{until: int|null, locked: bool, timed: bool} */
    private function debug(): array
    {
        return [
            'until'  => Profiler::debugUntil(),
            'locked' => Profiler::debugLocked(),
            'timed'  => defined('SAVEQUERIES') && SAVEQUERIES === true,
        ];
    }

    public function updateSampleRate(WP_REST_Request $request): WP_REST_Response
    {
        $rate = $request->get_param('sampleRate');
        $rate = is_numeric($rate) ? (float) $rate : Profiler::DEFAULT_SAMPLE_RATE;
        // Autoloaded: read at the end of every profiled request, it must not cost a query.
        update_option(Profiler::SAMPLE_OPTION, $rate, true);
        // Read back rather than trust update_option(), false for an unchanged value too.
        if (abs(Profiler::sampleRate() - $rate) > 1e-9) {
            return new WP_REST_Response(['error' => 'Could not save the sample rate.'], 500);
        }

        return new WP_REST_Response(['sampleRate' => $rate], 200);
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
            'lines'   => $source === null ? [] : $this->lines($sources[$source]),
            'profiling' => defined('LOOPRESS_PROFILE'),
            'debug'     => $this->debug(),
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
        $candidates = ['php' => (string) ini_get('error_log'), 'debug' => WP_CONTENT_DIR . '/debug.log', 'profile' => Profiler::logPath(), 'sample' => Profiler::samplePath()];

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

    /**
     * The last TAIL_BYTES of a log. Just after a profile log rotated, its current file is short:
     * the end of the previous one fills the rest, so the tab never starts from an empty file.
     *
     * @return list<string>
     */
    public function lines(string $path): array
    {
        $lines    = $this->tail($path, self::TAIL_BYTES);
        $previous = substr($path, 0, -4) . '.1.php';
        $left     = self::TAIL_BYTES - (int) filesize($path);
        if (in_array($path, [Profiler::logPath(), Profiler::samplePath()], true) && $left > 0 && is_file($previous)) {
            $lines = [...$this->tail($previous, $left), ...$lines];
        }

        // The guard line that keeps the profile log from being served.
        return array_values(array_filter($lines, static fn(string $line): bool => $line . "\n" !== Profiler::LOG_GUARD));
    }

    /** @return list<string> */
    public function tail(string $path, int $bytes = self::TAIL_BYTES): array
    {
        $size   = (int) filesize($path);
        $handle = fopen($path, 'rb'); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fopen -- reads only the end of a possibly huge file, WP_Filesystem has no seek
        if ($handle === false) {
            return [];
        }

        $offset = max(0, $size - $bytes);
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
