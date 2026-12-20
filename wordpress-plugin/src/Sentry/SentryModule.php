<?php

declare(strict_types=1);

namespace Loopress\Sentry;

use Loopress\Contract\Module;
use Loopress\Shared\AutoloadedOptions;
use Sentry\Event;
use Sentry\ExceptionDataBag;
use Sentry\Frame;
use Sentry\Stacktrace;

/**
 * Initializes the Sentry PHP SDK on boot (plugins_loaded priority 1), so its default
 * error/exception/fatal handlers are installed for the rest of the request. An empty DSN is
 * a documented no-op for the SDK (Options::normalizeDsnOption treats '' the same as null), so
 * this is safe to ship before a real DSN is filled in below. Filtered via before_send rather
 * than scoped some other way: Sentry's global handlers are the only thing that also catches
 * fatals, and this plugin doesn't control every code path that can throw during a request, so
 * wrapping call sites one by one would miss some. before_send drops any event whose exception
 * was not raised in this plugin's own code (src/ or vendor/), so neither errors from the theme
 * or other plugins nor errors from the site's own pushed api/, hooks/ and blocks/ files (which
 * run through the plugin's loaders) are ever sent.
 *
 * Gated on Consent::isEnabled() (opt-in, see Consent): the SDK's global handlers must not
 * install at all unless the admin has switched it on in the Settings tab, not just have
 * before_send drop events afterward, otherwise the SDK would still be reaching out to Sentry
 * before any consent was given.
 */
final readonly class SentryModule implements Module
{
    private const string DSN = 'https://3e9a6e7e6b46c9989465833cf2605581@o4511586904309760.ingest.de.sentry.io/4511791253487696';

    /** @psalm-api built by the DI container */
    public function __construct(private SentryConsentController $controller) {}

    public function boot(): void
    {
        add_action('rest_api_init', fn() => $this->controller->register_routes());
        add_filter('loopress_notifications', static function (array $items): array {
            if (Consent::status() === null) {
                $items[] = ['id' => 'consent-sentry', 'status' => 'info', 'label' => __('Send crash reports to Loopress?', 'loopress')];
            }

            return $items;
        });
        // Read just below, on every request.
        add_filter(AutoloadedOptions::FILTER, static fn(array $options): array => $options + [Consent::OPTION => Consent::UNDECIDED]);

        if (!Consent::isEnabled()) {
            return;
        }

        \Sentry\init([
            'dsn'         => self::DSN,
            'environment' => (defined('WP_DEBUG') && WP_DEBUG) ? 'development' : 'production',
            'release'     => LOOPRESS_VERSION,
            'max_request_body_size' => 'never',
            // Nothing the SDK collects on its own may leave the site: switch every category off.
            // No source lines around each frame either, they would carry the site's or the plugin's code.
            'data_collection' => [
                'user_info'             => false,
                'cookies'               => ['mode' => 'off'],
                'http_headers'          => ['mode' => 'off'],
                'http_bodies'           => [],
                'url_query_params'      => ['mode' => 'off'],
                'stack_frame_variables' => false,
                'frame_context_lines'   => 0,
                'database_query_data'   => false,
                'queues'                => false,
                'gen_ai'                => ['inputs' => false, 'outputs' => false],
            ],
            'before_send' => static fn(Event $event): ?Event => self::isOwnEvent($event) ? self::scrub($event) : null,
        ]);
    }

    /**
     * Keeps only what the consent card lists: the error, its stack trace, the plugin version, the
     * environment and the request's method and URL. Drops the server name, the user, the OS and
     * runtime contexts (the OS kernel string carries the hostname), the Composer module list, and every
     * request field but the method and the URL without its query string (headers, cookies, body,
     * query string, env). Every stack frame loses its arguments (vars) and source context lines,
     * which can hold tokens, option values or content, and its paths are cut down to a path
     * relative to the WordPress root, since absolute paths often carry the hosting account name.
     */
    public static function scrub(Event $event): Event
    {
        $event->setServerName(null);
        $event->setUser(null);
        $event->setOsContext(null);
        $event->setRuntimeContext(null);
        $event->setModules([]);

        $request  = $event->getRequest();
        $filtered = [];
        if (isset($request['method']) && is_string($request['method'])) {
            $filtered['method'] = $request['method'];
        }
        if (isset($request['url']) && is_string($request['url'])) {
            $urlPath = wp_parse_url($request['url'], PHP_URL_PATH);
            $filtered['url'] = is_string($urlPath) ? $urlPath : '/';
        }
        $event->setRequest($filtered);

        foreach ($event->getExceptions() as $exception) {
            self::scrubExceptionStacktrace($exception);
        }
        $stacktrace = $event->getStacktrace();
        if ($stacktrace !== null) {
            $event->setStacktrace(self::scrubStacktrace($stacktrace));
        }

        return $event;
    }

    private static function scrubExceptionStacktrace(ExceptionDataBag $exception): void
    {
        $stacktrace = $exception->getStacktrace();
        if ($stacktrace !== null) {
            $exception->setStacktrace(self::scrubStacktrace($stacktrace));
        }
    }

    private static function scrubStacktrace(Stacktrace $stacktrace): Stacktrace
    {
        $frames = [];
        foreach ($stacktrace->getFrames() as $frame) {
            $absolute = $frame->getAbsoluteFilePath();
            $frames[] = new Frame(
                $frame->getFunctionName(),
                self::relativePath($frame->getFile()),
                $frame->getLine(),
                $frame->getRawFunctionName(),
                $absolute === null ? null : self::relativePath($absolute),
                [],
                $frame->isInApp()
            );
        }

        return new Stacktrace($frames);
    }

    /** Relative to ABSPATH when under it, the bare file name otherwise: never an absolute path. */
    private static function relativePath(string $path): string
    {
        if ($path === Frame::INTERNAL_FRAME_FILENAME) {
            return $path;
        }
        $root = defined('ABSPATH') ? ABSPATH : '';
        if ($root !== '' && str_starts_with($path, $root)) {
            return substr($path, strlen($root));
        }
        if (!str_starts_with($path, '/') && !str_starts_with($path, '\\\\') && preg_match('/^[A-Za-z]:[\\\\\/]/', $path) !== 1) {
            return $path;
        }

        return basename($path);
    }

    /**
     * True only when every exception of the event was raised (top frame) in the plugin's own
     * src/ or vendor/ code. Kept public and side-effect free so it's testable without booting
     * the SDK itself.
     */
    public static function isOwnEvent(Event $event): bool
    {
        $exceptions = $event->getExceptions();
        if ($exceptions === []) {
            return false;
        }
        foreach ($exceptions as $exception) {
            if (!self::raisedInPluginCode($exception)) {
                return false;
            }
        }

        return true;
    }

    private static function raisedInPluginCode(ExceptionDataBag $exception): bool
    {
        $frames = array_reverse($exception->getStacktrace()?->getFrames() ?? []);
        foreach ($frames as $frame) {
            if ($frame->isInternal()) {
                continue;
            }
            $path = $frame->getAbsoluteFilePath() ?? $frame->getFile();

            return str_starts_with($path, LOOPRESS_PLUGIN_PATH . 'src/')
                || str_starts_with($path, LOOPRESS_PLUGIN_PATH . 'vendor/');
        }

        return false;
    }
}
