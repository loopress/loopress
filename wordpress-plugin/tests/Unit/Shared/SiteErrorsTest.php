<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Shared;

use Loopress\Shared\FileWriter;
use Loopress\Shared\Profiler;
use Loopress\Shared\SiteErrors;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;
use PHPUnit\Framework\TestCase;

// Its own process per test: static, request-scoped state and constants, each test is a new request.
#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class SiteErrorsTest extends TestCase
{
    private const string GUARDLESS = "<?php\n\ndeclare(strict_types=1);\n\nreturn static function (callable \$inner): void {\n    \$inner();\n    throw new \\TypeError('jane@example.com in /var/www/secret');\n};\n";

    private string $root;

    protected function setUp(): void
    {
        parent::setUp();
        $this->root = (string) realpath(sys_get_temp_dir()) . '/loopress-errors-' . bin2hex(random_bytes(4));
        define('WP_CONTENT_DIR', $this->root . '/wp-content');
        if (!defined('ABSPATH')) {
            define('ABSPATH', $this->root . '/');
        }
    }

    protected function tearDown(): void
    {
        exec('rm -rf ' . escapeshellarg($this->root));
        parent::tearDown();
    }

    private function file(string $path, string $code): string
    {
        $file = $this->root . '/' . $path;
        if (!is_dir(dirname($file))) {
            mkdir(dirname($file), 0o777, true);
        }
        file_put_contents($file, $code);

        return $file;
    }

    /** @return callable(callable(): void): void */
    private function code(string $path, string $code = self::GUARDLESS): callable
    {
        $callback = require_once $this->file($path, $code);
        self::assertIsCallable($callback);

        return $callback;
    }

    /** @param callable(): mixed $callback */
    private static function measure(string $label, callable $callback): ?\Throwable
    {
        try {
            Profiler::measure($label, $callback);
        } catch (\Throwable $e) {
            return $e;
        }

        return null;
    }

    /** @return \Closure(): void */
    private static function nothing(): \Closure
    {
        return static function (): void {};
    }

    public function testAnErrorInTheSitesFileIsReportedWithoutItsMessage(): void
    {
        $code = $this->code('wp-content/loopress/api/catalog.php');
        for ($i = 0; $i < 2; $i++) {
            self::measure('route Catalog::get', static fn() => $code(self::nothing()));
        }

        // Exactly these keys: no message, no trace, no absolute path.
        self::assertSame([['type' => 'TypeError', 'file' => 'api/catalog.php', 'line' => 7, 'label' => 'route Catalog::get', 'count' => 2]], SiteErrors::report());
        self::assertSame(['api/catalog.php'], SiteErrors::filesToReport());
    }

    public function testTheLineIsTheOneOfTheRepoWhenAPushAddedTheGuard(): void
    {
        $guarded = FileWriter::withGuard(self::GUARDLESS);
        $code    = $this->code('wp-content/loopress/api/catalog.php', $guarded);
        $thrown  = self::measure('route Catalog::get', static fn() => $code(self::nothing()));

        self::assertSame(11, $thrown?->getLine());
        self::assertSame(7, SiteErrors::report()[0]['line'] ?? null);
    }

    public function testAnErrorThrownElsewhereIsReportedWhereTheSitesCodeLedToIt(): void
    {
        $site      = $this->code('wp-content/loopress/hooks/title.php');
        $wordpress = $this->code('wp-includes/post.php');
        self::measure('filter title.php::clean', static fn() => $site(static fn() => $wordpress(self::nothing())));

        $error = SiteErrors::report()[0];
        self::assertSame(['TypeError', 'hooks/title.php', 6], [$error['type'], $error['file'], $error['line'] ?? null]);
    }

    /** @return iterable<string, array{string, string}> */
    public static function origins(): iterable
    {
        yield 'WordPress' => ['wp-includes/post.php', 'wordpress'];
        yield 'a plugin' => ['wp-content/plugins/woocommerce/includes/cart.php', 'plugin woocommerce'];
        yield 'a single-file plugin' => ['wp-content/mu-plugins/host.php', 'plugin host'];
        yield 'a theme' => ['wp-content/themes/astra/functions.php', 'theme astra'];
        yield 'a package' => ['wp-content/loopress/vendor/acme/pdf/src/Pdf.php', 'vendor acme/pdf'];
        yield 'a drop-in' => ['wp-content/db.php', 'other'];
    }

    #[DataProvider('origins')]
    public function testWithNoCodeOfTheSiteOnlyTheOriginIsReported(string $path, string $origin): void
    {
        $code = $this->code($path);
        self::measure('loopress boot', static fn() => $code(self::nothing()));

        self::assertSame([['type' => 'TypeError', 'file' => $origin, 'label' => 'loopress boot', 'count' => 1]], SiteErrors::report());
    }

    public function testAPluginBehindASymlinkKeepsItsName(): void
    {
        $GLOBALS['wp_plugin_paths'] = [$this->root . '/wp-content/plugins/shop' => $this->root . '/src/shop-dev'];
        $code = $this->code('src/shop-dev/shop.php');
        self::measure('loopress boot', static fn() => $code(self::nothing()));

        self::assertSame('plugin shop', SiteErrors::report()[0]['file']);
    }

    public function testAnExceptionCrossingTwoMeasuresCountsOnceAndIsTheSameObject(): void
    {
        $error  = new \LogicException('boom');
        $thrown = self::measure('route Catalog::get', static fn(): mixed => Profiler::measure('filter title.php::clean', static fn(): never => throw $error));

        self::assertSame($error, $thrown);
        $report = SiteErrors::report();
        self::assertCount(1, $report);
        self::assertSame(['filter title.php::clean', 1], [$report[0]['label'] ?? null, $report[0]['count']]);
    }

    public function testAnAnonymousClassNeverShowsItsPath(): void
    {
        self::measure('route A::get', static fn(): never => throw new class('x') extends \RuntimeException {});

        self::assertSame('RuntimeException@anonymous', SiteErrors::report()[0]['type']);
    }

    public function testAFileThatDoesNotLoadIsReportedButNeverWorthALineByItself(): void
    {
        $file = $this->file('wp-content/loopress/api/broken.php', FileWriter::withGuard("<?php\ndeclare(strict_types=1);\nfinal class Broken {\n    public \$ = 1;\n}\n"));
        try {
            require_once $file;
        } catch (\ParseError $e) {
            SiteErrors::notLoaded($e, 'api/broken.php');
        }

        self::assertSame([], SiteErrors::filesToReport());
        self::assertSame([['type' => 'ParseError', 'file' => 'api/broken.php', 'line' => 4, 'label' => 'load api/broken.php', 'count' => 1]], SiteErrors::report());
    }

    public function testFiveErrorsAtMost(): void
    {
        for ($i = 0; $i < 8; $i++) {
            self::measure("route R{$i}::get", static fn(): never => throw new \LogicException('boom'));
        }

        self::assertCount(5, SiteErrors::report());
    }

    /** @return iterable<string, array{string, list<array<string, mixed>>}> */
    public static function endings(): iterable
    {
        yield 'an uncaught exception' => [
            "throw new TypeError('jane@example.com in /var/www/secret');",
            [['type' => 'TypeError', 'file' => 'hooks/end.php', 'line' => 3, 'count' => 1]],
        ];
        yield 'a chain gives the class thrown last, whose line PHP gives' => [
            "throw new DomainException('Next Secret: x', 0, new TypeError(\"a\\n\\nNext Secret: b\"));",
            [['type' => 'DomainException', 'file' => 'hooks/end.php', 'line' => 3, 'count' => 1]],
        ];
        yield 'a message that looks like a chain' => [
            'throw new TypeError("a\\n\\nNext RuntimeException: b");',
            [['type' => 'TypeError', 'file' => 'hooks/end.php', 'line' => 3, 'count' => 1]],
        ];
        yield 'the exception that ended the request, after five others filled the list' => [
            "for (\$i = 0; \$i < 5; \$i++) { try { Loopress\\Shared\\Profiler::measure(\"r{\$i}\", static fn() => throw new LogicException()); } catch (LogicException) {} }\nLoopress\\Shared\\Profiler::measure('last', static fn() => throw new TypeError());",
            [
                ['type' => 'TypeError', 'file' => 'hooks/end.php', 'line' => 4, 'count' => 1],
                ...array_map(static fn(int $i): array => ['type' => 'LogicException', 'file' => 'hooks/end.php', 'line' => 3, 'label' => "r{$i}", 'count' => 1], range(0, 3)),
            ],
        ];
        yield 'an anonymous class' => [
            "throw new class('x') extends Exception {};",
            [['type' => 'Exception@anonymous', 'file' => 'hooks/end.php', 'line' => 3, 'count' => 1]],
        ];
        yield 'an uncaught exception that crossed a measure counts once' => [
            "Loopress\\Shared\\Profiler::measure('action end.php::run', static fn() => throw new TypeError('x'));",
            [['type' => 'TypeError', 'file' => 'hooks/end.php', 'line' => 3, 'label' => 'action end.php::run', 'count' => 1]],
        ];
        yield 'a fatal error says which code was running' => [
            "Loopress\\Shared\\Profiler::measure('action end.php::run', static fn() => str_repeat('x', PHP_INT_MAX >> 8));",
            [['type' => 'Fatal error', 'file' => 'hooks/end.php', 'line' => 3, 'label' => 'action end.php::run', 'count' => 1]],
        ];
        yield 'a warning left there is not an error' => ["@trigger_error('x', E_USER_WARNING);", []];
    }

    // A real script: only PHP itself fills error_get_last() with a fatal error.
    /** @param list<array<string, mixed>> $expected */
    #[DataProvider('endings')]
    public function testTheErrorThatEndedTheRequest(string $ending, array $expected): void
    {
        $end    = $this->file('wp-content/loopress/hooks/end.php', "<?php\n\n{$ending}\n");
        $script = $this->file('request.php', '<?php
            require "' . dirname(__DIR__, 3) . '/vendor/autoload.php";
            define("WP_CONTENT_DIR", __DIR__ . "/wp-content");
            register_shutdown_function(static function (): void {
                Loopress\Shared\Profiler::closeInterrupted();
                echo "REPORT", json_encode(Loopress\Shared\SiteErrors::report());
            });
            require "' . $end . '";');
        $output = (string) shell_exec(escapeshellarg(PHP_BINARY) . ' -d display_errors=0 -d log_errors=0 -d memory_limit=128M ' . escapeshellarg($script));

        self::assertSame($expected, json_decode(explode('REPORT', $output)[1] ?? '', true));
    }
}
