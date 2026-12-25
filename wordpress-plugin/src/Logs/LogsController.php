<?php

declare(strict_types=1);

namespace Loopress\Logs;

use Loopress\Shared\LogRedactor;
use Loopress\Shared\RestApi\MapsServiceExceptions;
use Loopress\SiteReport\SiteToken;
use WP_REST_Request;
use WP_REST_Response;

/**
 * GET loopress/v1/logs: the log files PHP writes to on this site and the profile logs
 * (RequestLog), and the last lines of one. Read by the Logs and Performance tabs.
 *
 * The request only names a source (`profile`, `sample`, `php`, `debug`), never a path: the paths come from the
 * site's own configuration, so this endpoint can't be turned into a file reader. Only the end of
 * the file is read, a debug.log left on for months can weigh gigabytes. Server logs (access logs)
 * are not listed: PHP rarely may read them (open_basedir), and they aren't PHP's to find.
 * @psalm-api
 */
final class LogsController
{
    use MapsServiceExceptions;

    private const int TAIL_BYTES = 512 * 1024;

    // A line of a PEM key body, on its own or written as its own log entry.
    private const string KEY_BODY = '~^(?:\[[^\]]*\] (?:PHP )?\s*)?[A-Za-z0-9+/]{32,}={0,2}\s*$~D';

    public function register_routes(): void
    {
        register_rest_route('loopress/v1', '/logs', [
            'methods'             => 'GET',
            'callback'            => [$this, 'read'],
            'permission_callback' => $this->permissionCallback(),
        ]);
        register_rest_route('loopress/v1', '/performance', [
            'methods'             => 'GET',
            'callback'            => [$this, 'performance'],
            'permission_callback' => $this->permissionCallback(),
            'args'                => [
                // Unix seconds, or `<n>s` for that long ago by this server's clock.
                'since'    => ['type' => 'string', 'pattern' => '^[0-9]+s?$'],
                'endpoint' => ['type' => 'string'],
                'loopress' => ['type' => 'boolean', 'default' => false],
            ],
        ]);
        register_rest_route('loopress/v1', '/logs/sample-rate', [
            [
                'methods'             => 'GET',
                'callback'            => fn(): WP_REST_Response => new WP_REST_Response($this->sampleRate(), 200),
                'permission_callback' => $this->permissionCallback(),
            ],
            [
                'methods'             => 'PUT',
                'callback'            => [$this, 'updateSampleRate'],
                'permission_callback' => $this->permissionCallback(),
                'args'                => [
                    'sampleRate' => [
                        'required' => true,
                        'oneOf'    => [
                            ['type' => 'number', 'minimum' => 0, 'maximum' => 1],
                            ['type' => 'string', 'enum' => [RequestLog::AUTOMATIC]],
                        ],
                    ],
                ],
            ],
        ]);
        register_rest_route('loopress/v1', '/logs/threshold', [
            [
                'methods'             => 'GET',
                'callback'            => fn(): WP_REST_Response => new WP_REST_Response($this->threshold(), 200),
                'permission_callback' => $this->permissionCallback(),
            ],
            [
                'methods'             => 'PUT',
                'callback'            => [$this, 'updateThreshold'],
                'permission_callback' => $this->permissionCallback(),
                'args'                => [
                    'threshold' => [
                        'required' => true,
                        'oneOf'    => [
                            ['type' => 'number', 'minimum' => 0],
                            ['type' => 'string', 'enum' => [RequestLog::OFF]],
                        ],
                    ],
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

    /**
     * On a multisite the logs hold every site's requests and errors: network administrators only.
     *
     * @return callable(mixed...): bool
     */
    private function permissionCallback(): callable
    {
        return static fn(): bool => current_user_can(is_multisite() ? 'manage_network_options' : 'manage_options');
    }

    public function updateDebug(WP_REST_Request $request): WP_REST_Response
    {
        return $this->mapServiceExceptions(function () use ($request): WP_REST_Response {
            $enabled = $request->get_param('enabled') === true;
            if ($enabled && SqlQueries::debugLocked()) {
                throw new DebugModeLockedException('SAVEQUERIES is already defined on this site, debug mode cannot change it.');
            }

            // 0 rather than deleted: a missing option costs a query on every request (AutoloadedOptions).
            $until = $enabled ? time() + SqlQueries::DEBUG_SECONDS : 0;
            update_option(SqlQueries::DEBUG_OPTION, $until, true);
            // Read back rather than trust update_option(), false for an unchanged value too.
            if ((SqlQueries::debugUntil() ?? 0) !== $until) {
                throw new SettingNotSavedException('Could not save debug mode.');
            }

            return new WP_REST_Response($this->debug(), 200);
        }, [DebugModeLockedException::class => 409]);
    }

    // secondsLeft: the browser's clock can differ from the server's.
    /** @return array{until: int|null, secondsLeft: int|null, locked: bool, timed: bool} */
    private function debug(): array
    {
        $until = SqlQueries::debugUntil();

        return [
            'until'       => $until,
            'secondsLeft' => $until === null ? null : $until - time(),
            'locked'      => SqlQueries::debugLocked(),
            'timed'       => defined('SAVEQUERIES') && SAVEQUERIES === true,
        ];
    }

    public function updateSampleRate(WP_REST_Request $request): WP_REST_Response
    {
        return $this->mapServiceExceptions(function () use ($request): WP_REST_Response {
            $rate = $request->get_param('sampleRate');
            $rate = is_numeric($rate) ? (float) $rate : RequestLog::AUTOMATIC;
            // Autoloaded: read at the end of every profiled request, it must not cost a query.
            update_option(RequestLog::SAMPLE_OPTION, $rate, true);
            // Read back, as for debug mode.
            $saved = RequestLog::sampleSetting();
            if (is_float($saved) && is_float($rate) ? abs($saved - $rate) > 1e-9 : $saved !== $rate) {
                throw new SettingNotSavedException('Could not save the sample rate.');
            }

            return new WP_REST_Response($this->sampleRate(), 200);
        });
    }

    // current: the share drawn now, which `auto` changes over time.
    /** @return array{sampleRate: float|'auto', current: float} */
    private function sampleRate(): array
    {
        return ['sampleRate' => RequestLog::sampleSetting(), 'current' => RequestLog::sampleRate()];
    }

    public function updateThreshold(WP_REST_Request $request): WP_REST_Response
    {
        return $this->mapServiceExceptions(function () use ($request): WP_REST_Response {
            if (RequestLog::thresholdLocked()) {
                throw new ThresholdLockedException('LOOPRESS_PROFILE is defined in wp-config.php, the threshold cannot be changed here.');
            }

            $threshold = RequestLog::threshold($request->get_param('threshold'));
            // Autoloaded: read on every request.
            update_option(RequestLog::THRESHOLD_OPTION, $threshold ?? RequestLog::OFF, true);
            // Read back, as for debug mode.
            if (RequestLog::thresholdMs() !== $threshold) {
                throw new SettingNotSavedException('Could not save the threshold.');
            }

            return new WP_REST_Response($this->threshold(), 200);
        }, [ThresholdLockedException::class => 409]);
    }

    /** @return array{threshold: float|'off', locked: bool} */
    private function threshold(): array
    {
        return ['threshold' => RequestLog::thresholdMs() ?? RequestLog::OFF, 'locked' => RequestLog::thresholdLocked()];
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
            // wp-content/debug.log is not listed on its own when it is another source's file.
            'debugLogSource' => $this->debugLogSource($sources),
            'lines'   => $source === null ? [] : $this->lines($sources[$source]),
            'profiling' => RequestLog::thresholdMs() !== null,
            'debug'     => $this->debug(),
            // The clock that dates the lines, for `lps logs --since 10m`.
            'now'       => time(),
        ], 200);
    }

    // The sums of the whole profile logs, never their lines.
    public function performance(WP_REST_Request $request): WP_REST_Response
    {
        $now   = time();
        $given = $request->get_param('since');
        $since = null;
        if (is_string($given) && $given !== '') {
            $since = str_ends_with($given, 's') ? $now - (int) $given : (int) $given;
        }
        $endpoint = $request->get_param('endpoint');
        $sums     = new ProfileSums(
            new LogRedactor(['site-token' => SiteToken::get()]),
            $since,
            is_string($endpoint) ? $endpoint : '',
            $request->get_param('loopress') === true,
        );

        foreach ([ProfileLog::logPath() => false, ProfileLog::samplePath() => true] as $path => $sample) {
            // The previous file first: the lines stay oldest first.
            foreach ([substr($path, 0, -4) . '.1.php', $path] as $file) {
                $handle = is_file($file) && is_readable($file) ? fopen($file, 'rb') : false; // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fopen -- read line by line, WP_Filesystem reads whole files
                if ($handle === false) {
                    continue;
                }
                for ($line = fgets($handle); $line !== false; $line = fgets($handle)) {
                    $sums->add($line, $sample);
                }
                fclose($handle); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fclose -- pairs the fopen() above
            }
        }

        return new WP_REST_Response([
            'now'        => $now,
            'since'      => $since,
            'profiling'  => RequestLog::thresholdMs() !== null,
            'threshold'  => RequestLog::thresholdMs() ?? RequestLog::OFF,
            'sampleRate' => RequestLog::sampleRate(),
            'debug'      => $this->debug(),
        ] + $sums->result(), 200);
    }

    /** @param array<string, string> $sources */
    private function debugLogSource(array $sources): ?string
    {
        $real = realpath(WP_CONTENT_DIR . '/debug.log');
        foreach ($sources as $id => $path) {
            if ($real !== false && realpath($path) === $real) {
                return $id;
            }
        }

        return null;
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
        $candidates = ['php' => (string) ini_get('error_log'), 'debug' => WP_CONTENT_DIR . '/debug.log', 'profile' => ProfileLog::logPath(), 'sample' => ProfileLog::samplePath()];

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
     * The last $bytes of a log. Just after a profile log rotated, its current file is short: the
     * end of the previous one fills the rest, so the tab never starts from an empty file. Secrets,
     * emails and IP addresses are removed (LogRedactor): the raw lines never leave the site.
     *
     * @return list<string>
     */
    public function lines(string $path, int $bytes = self::TAIL_BYTES): array
    {
        ['lines' => $lines, 'size' => $size] = $this->tail($path, $bytes);
        $previous = substr($path, 0, -4) . '.1.php';
        if (in_array($path, [ProfileLog::logPath(), ProfileLog::samplePath()], true) && $size < $bytes && is_file($previous)) {
            $lines = [...$this->tail($previous, $bytes - $size)['lines'], ...$lines];
        }

        // The guard line that keeps the profile log from being served.
        $lines = array_filter($lines, static fn(string $line): bool => $line . "\n" !== ProfileLog::LOG_GUARD);
        // As one text: a private key covers several lines.
        $redacted = (new LogRedactor(['site-token' => SiteToken::get()]))->redact(implode("\n", $lines));

        return $redacted === '' ? [] : explode("\n", $redacted);
    }

    /** @return array{lines: list<string>, size: int} */
    private function tail(string $path, int $bytes): array
    {
        $handle = fopen($path, 'rb'); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fopen -- reads only the end of a possibly huge file, WP_Filesystem has no seek
        if ($handle === false) {
            return ['lines' => [], 'size' => 0];
        }

        // The size of the file just opened: the one at $path can be another by now, rotated.
        $size = fstat($handle)['size'] ?? 0;
        // From one byte earlier: what comes before the first line break is then never a whole
        // line, and is empty when the window starts exactly on one.
        $offset = max(0, $size - $bytes - 1);
        // A PHP log dates every entry: its first line tells whether this file is one.
        $dated = $size > $bytes && preg_match(LogRedactor::TIMESTAMP, (string) fgets($handle, 64)) === 1;
        fseek($handle, $offset);
        // Up to that size, a log can grow while it is read.
        $content = (string) stream_get_contents($handle, $size - $offset);
        fclose($handle); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fclose -- pairs the fopen() above

        $lines = explode("\n", $content);
        if ($size > $bytes) {
            // Counted, then cut once: array_shift() renumbers every line that is left.
            $first = 1;
            // The rest of an entry cut by the window: without its first line, nothing tells that
            // these are values of a database query.
            while ($dated && isset($lines[$first]) && preg_match(LogRedactor::TIMESTAMP, $lines[$first]) !== 1) {
                ++$first;
            }
            // The window can start inside a key whose BEGIN is cut off and which never ends:
            // nothing else tells these lines apart, so they are dropped here only.
            while (isset($lines[$first]) && preg_match(self::KEY_BODY, $lines[$first]) === 1) {
                ++$first;
            }
            $lines = array_slice($lines, $first);
        }

        return ['lines' => array_values(array_filter($lines, static fn(string $line): bool => $line !== '')), 'size' => $size];
    }
}
