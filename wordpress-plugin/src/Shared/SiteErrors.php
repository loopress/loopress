<?php

declare(strict_types=1);

namespace Loopress\Shared;

/**
 * The errors of the current request: what was thrown and where to look, never the message, which
 * can hold a SQL value, an email or a token. Filled by Profiler::measure() and AbstractFileLoader,
 * read by the profile log.
 *
 * Static and request-scoped like Profiler, for the same reason.
 *
 * @psalm-type Place = array{file: string, path: string|null, line: int}
 * @psalm-type Entry = array{type: string, file: string, path: string|null, line: int, label: string|null, count: int}
 */
final class SiteErrors
{
    // Distinct errors on one line of the log.
    private const int MAX = 5;

    // The types that end the request, as error_get_last() gives them.
    private const array FATAL_TYPES = [
        E_ERROR             => 'Fatal error',
        E_PARSE             => 'Parse error',
        E_CORE_ERROR        => 'Core error',
        E_COMPILE_ERROR     => 'Compile error',
        E_USER_ERROR        => 'User error',
        E_RECOVERABLE_ERROR => 'Recoverable error',
    ];

    // Under wp-content/loopress/ but not written by the site's developer.
    private const array NOT_SITE_CODE = ['vendor', 'container-cache', 'logs'];

    /** @var array<string, Entry> thrown while the site's code ran */
    private static array $caught = [];

    /** @var array<string, Entry> files that did not load */
    private static array $notLoaded = [];

    /** @var \WeakMap<\Throwable, true>|null exceptions already counted: one crosses every measure() it is nested in */
    private static ?\WeakMap $seen = null;

    /** @var array<string, string> "file:line" of every caught exception, as PHP gives them => its key in $caught */
    private static array $origins = [];

    public static function caught(\Throwable $error, string $label): void
    {
        self::$seen ??= new \WeakMap();
        if (isset(self::$seen[$error])) {
            return;
        }
        self::$seen[$error] = true;

        $type  = self::typeOf($error);
        $place = self::locate($error);
        self::$origins[$error->getFile() . ':' . $error->getLine()] = self::key($type, $place, $label);
        self::$caught = self::add(self::$caught, $type, $place, $label);
    }

    // Kept apart: it fails on every request, so it never makes a request worth a line by itself.
    public static function notLoaded(\Throwable $error, string $file): void
    {
        self::$notLoaded = self::add(self::$notLoaded, self::typeOf($error), self::locate($error), "load {$file}");
    }

    /**
     * Where the errors worth a line of their own are: not those of files that did not load.
     *
     * @return list<string>
     */
    public static function filesToReport(): array
    {
        return array_values(array_unique(array_column([...self::fatal(), ...array_values(self::$caught)], 'file')));
    }

    /**
     * The one that ended the request first, 5 at most.
     *
     * @return list<array{type: string, file: string, line?: int, label?: string, count: int}>
     */
    public static function report(): array
    {
        $errors = [];
        foreach (array_slice([...self::fatal(), ...array_values(self::$caught), ...array_values(self::$notLoaded)], 0, self::MAX) as $entry) {
            $error = ['type' => $entry['type'], 'file' => $entry['file']];
            if ($entry['path'] !== null) {
                $error['line'] = self::repoLine($entry['path'], $entry['line']);
            }
            if ($entry['label'] !== null) {
                $error['label'] = $entry['label'];
            }
            $errors[] = [...$error, 'count' => $entry['count']];
        }

        return $errors;
    }

    /**
     * @param array<string, Entry> $errors
     * @param Place $place
     * @return array<string, Entry>
     */
    private static function add(array $errors, string $type, array $place, ?string $label): array
    {
        $key = self::key($type, $place, $label);
        if (isset($errors[$key])) {
            ++$errors[$key]['count'];
        } elseif (count($errors) < self::MAX) {
            $errors[$key] = ['type' => $type, ...$place, 'label' => $label, 'count' => 1];
        }

        return $errors;
    }

    /** @param Place $place */
    private static function key(string $type, array $place, ?string $label): string
    {
        return implode("\n", [$type, $place['file'], $place['line'], $label ?? '']);
    }

    /**
     * The error that ended the request. An uncaught exception that crossed a measure() is already
     * in $caught, with a better place: its trace was there. Unless $caught was full.
     *
     * @return list<Entry>
     */
    private static function fatal(): array
    {
        $last = error_get_last();
        $type = self::FATAL_TYPES[$last['type'] ?? 0] ?? null;
        if ($last === null || $type === null) {
            return [];
        }

        $uncaught = str_starts_with($last['message'], 'Uncaught ');
        if ($uncaught && isset(self::$caught[self::$origins[$last['file'] . ':' . $last['line']] ?? ''])) {
            return [];
        }

        return array_values(self::add(
            [],
            $uncaught ? self::uncaughtClass($last['message']) ?? $type : $type,
            self::place($last['file'], $last['line']),
            Profiler::interruptedLabel(),
        ));
    }

    // PHP writes a chain innermost first ("Uncaught A: ... Next B: ..."), and the file and line it
    // gives are the last one's. The message itself can hold "Next something:", so a "Next" counts
    // only after the end of a stack trace, and only with the name of a loaded exception class.
    private static function uncaughtClass(string $message): ?string
    {
        preg_match_all('/(?:(?:\AUncaught )|(?:#\d+ \{main\}\n\nNext ))([A-Za-z_\x80-\xff][\w\\\\\x80-\xff]*(?:@anonymous)?)/', $message, $matches, PREG_SET_ORDER);
        foreach (array_reverse(array_column($matches, 1)) as $name) {
            $class = explode('@', $name)[0];
            if ($name === 'class@anonymous' || (class_exists($class, false) && is_subclass_of($class, \Throwable::class))) {
                return $name;
            }
        }

        return null;
    }

    // An anonymous class's name goes on with a null byte and its full path.
    private static function typeOf(\Throwable $error): string
    {
        return explode("\0", $error::class)[0];
    }

    /**
     * The site's own code nearest to the error, else only whose code threw it.
     *
     * @return Place
     */
    private static function locate(\Throwable $error): array
    {
        $origin = self::place($error->getFile(), $error->getLine());
        if ($origin['path'] !== null) {
            return $origin;
        }

        foreach ($error->getTrace() as $frame) {
            $place = self::place($frame['file'] ?? '', $frame['line'] ?? 0);
            if ($place['path'] !== null) {
                return $place;
            }
        }

        return $origin;
    }

    /**
     * `path` (absolute, never reported) and `line` only for the site's own code.
     *
     * @return Place
     */
    private static function place(string $file, int $line): array
    {
        // Code run by eval() is named "/path/file.php(12) : eval()'d code".
        if (preg_match('/^(.+?)\((\d+)\) : /', $file, $eval) === 1) {
            [$file, $line] = [$eval[1], (int) $eval[2]];
        }

        $relative = self::under(self::contentDir() . '/loopress', $file);
        if ($relative !== null && !in_array(explode('/', $relative)[0], self::NOT_SITE_CODE, true)) {
            return ['file' => $relative, 'path' => $file, 'line' => $line];
        }

        return ['file' => self::origin($file), 'path' => null, 'line' => 0];
    }

    private static function origin(string $file): string
    {
        $content = self::contentDir();
        $vendor  = self::under($content . '/loopress/vendor', $file);
        if ($vendor !== null) {
            // <vendor>/<package>/..., less for the autoloader's own files.
            return 'vendor ' . implode('/', array_slice(explode('/', $vendor), 0, max(1, min(2, substr_count($vendor, '/')))));
        }

        /** @var mixed $links WordPress's own map of symlinked plugins: folder => real folder */
        $links = $GLOBALS['wp_plugin_paths'] ?? null;
        foreach (is_array($links) ? $links : [] as $dir => $real) {
            if (is_string($real) && self::under($real, $file) !== null) {
                return 'plugin ' . basename((string) $dir);
            }
        }

        $folders = [
            [self::constant('WP_PLUGIN_DIR', $content . '/plugins'), 'plugin'],
            [self::constant('WPMU_PLUGIN_DIR', $content . '/mu-plugins'), 'plugin'],
            [$content . '/themes', 'theme'],
        ];
        foreach ($folders as [$folder, $kind]) {
            $relative = self::under($folder, $file);
            if ($relative !== null) {
                return $kind . ' ' . basename(explode('/', $relative)[0], '.php');
            }
        }

        $root = self::constant('ABSPATH', '');
        foreach (['wp-includes', 'wp-admin'] as $core) {
            if (self::under(rtrim($root, '/\\') . '/' . $core, $file) !== null) {
                return 'wordpress'; // phpcs:ignore WordPress.WP.CapitalPDangit.MisspelledInText -- an identifier in the log, not the name in a sentence
            }
        }

        // A drop-in, wp-config.php, a theme outside wp-content...
        return 'other';
    }

    // $file relative to $folder, null when it is not in it. PHP names a file by its real path,
    // WordPress's constants can go through a symlink.
    private static function under(string $folder, string $file): ?string
    {
        $file = str_replace('\\', '/', $file);
        foreach ([$folder, realpath($folder)] as $candidate) {
            $prefix = is_string($candidate) ? rtrim(str_replace('\\', '/', $candidate), '/') . '/' : '/';
            if ($prefix !== '/' && str_starts_with($file, $prefix)) {
                return substr($file, strlen($prefix));
            }
        }

        return null;
    }

    private static function contentDir(): string
    {
        return self::constant('WP_CONTENT_DIR', '');
    }

    private static function constant(string $name, string $fallback): string
    {
        $value = defined($name) ? constant($name) : null;

        return is_string($value) ? $value : $fallback;
    }

    private static function repoLine(string $path, int $line): int
    {
        $code = is_readable($path) ? file_get_contents($path) : false; // phpcs:ignore WordPress.WP.AlternativeFunctions.file_get_contents_file_get_contents -- a local file under wp-content/, read on shutdown where WP_Filesystem is not set up

        return is_string($code) ? FileWriter::repoLine($code, $line) : $line;
    }
}
