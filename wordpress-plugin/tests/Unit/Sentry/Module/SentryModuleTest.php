<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Sentry\Module;

use Brain\Monkey;
use Brain\Monkey\Functions;
use Loopress\Sentry\Module\SentryModule;
use PHPUnit\Framework\TestCase;
use RuntimeException;
use Sentry\Event;
use Sentry\ExceptionDataBag;
use Sentry\Frame;
use Sentry\Context\OsContext;
use Sentry\Context\RuntimeContext;
use Sentry\Stacktrace;
use Sentry\UserDataBag;

class SentryModuleTest extends TestCase
{
    public function test_reports_events_originating_from_this_plugins_own_files(): void
    {
        $event = $this->eventWithFrameFile(LOOPRESS_PLUGIN_PATH . 'src/Sentry/Module/SentryModule.php');

        $this->assertTrue(SentryModule::isOwnEvent($event));
    }

    public function test_ignores_events_originating_from_outside_this_plugin(): void
    {
        $event = $this->eventWithFrameFile('/var/www/html/wp-content/themes/twentytwentyfour/functions.php');

        $this->assertFalse(SentryModule::isOwnEvent($event));
    }

    public function test_ignores_events_raised_in_the_sites_pushed_files_even_when_called_by_the_plugin(): void
    {
        $event = Event::createEvent();
        $event->setExceptions([
            new ExceptionDataBag(new RuntimeException('boom'), new Stacktrace([
                new Frame(null, LOOPRESS_PLUGIN_PATH . 'loopress.php', 10),
                new Frame('load', LOOPRESS_PLUGIN_PATH . 'src/Infrastructure/AbstractFileLoader.php', 60),
                new Frame(null, '/var/www/html/wp-content/loopress/hooks/Checkout.php', 12),
            ])),
        ]);

        $this->assertFalse(SentryModule::isOwnEvent($event));
    }

    public function test_reports_events_raised_in_the_plugins_vendor_code(): void
    {
        $event = $this->eventWithFrameFile(LOOPRESS_PLUGIN_PATH . 'vendor/php-di/php-di/src/Container.php');

        $this->assertTrue(SentryModule::isOwnEvent($event));
    }

    public function test_ignores_events_when_any_chained_exception_was_raised_outside_the_plugin(): void
    {
        $event = Event::createEvent();
        $event->setExceptions([
            new ExceptionDataBag(new RuntimeException('inner'), new Stacktrace([
                new Frame(null, '/var/www/html/wp-content/loopress/api/v1/orders.php', 3),
            ])),
            new ExceptionDataBag(new RuntimeException('outer'), new Stacktrace([
                new Frame(null, LOOPRESS_PLUGIN_PATH . 'src/Api/Loader.php', 8),
            ])),
        ]);

        $this->assertFalse(SentryModule::isOwnEvent($event));
    }

    public function test_scrub_drops_frame_vars_context_lines_and_absolute_paths(): void
    {
        $frame = new Frame(
            'post',
            LOOPRESS_PLUGIN_PATH . 'src/SiteReport/ReportSender.php',
            42,
            'Loopress\\SiteReport\\ReportSender::post',
            LOOPRESS_PLUGIN_PATH . 'src/SiteReport/ReportSender.php',
            ['token' => 'lps_secret_token']
        );
        $frame->setPreContext(['$token = get_option("secret");']);
        $frame->setContextLine('wp_remote_post($url, $token);');
        $frame->setPostContext(['return;']);
        $other = new Frame(null, '/home/acme-hosting/public_html/wp-content/loopress/hooks/Foo.php', 7, null, '/home/acme-hosting/public_html/wp-content/loopress/hooks/Foo.php');
        $event = Event::createEvent();
        $event->setExceptions([new ExceptionDataBag(new RuntimeException('boom'), new Stacktrace([$other, $frame]))]);
        $event->setStacktrace(new Stacktrace([$frame]));

        $scrubbed = SentryModule::scrub($event);

        $frames = [
            ...($scrubbed->getExceptions()[0]->getStacktrace()?->getFrames() ?? []),
            ...($scrubbed->getStacktrace()?->getFrames() ?? []),
        ];
        $this->assertCount(3, $frames);
        foreach ($frames as $scrubbedFrame) {
            $this->assertSame([], $scrubbedFrame->getVars());
            $this->assertSame([], $scrubbedFrame->getPreContext());
            $this->assertNull($scrubbedFrame->getContextLine());
            $this->assertSame([], $scrubbedFrame->getPostContext());
            $this->assertStringStartsNotWith('/', $scrubbedFrame->getFile());
            $this->assertStringStartsNotWith('/', (string) $scrubbedFrame->getAbsoluteFilePath());
            $this->assertStringNotContainsString('acme-hosting', $scrubbedFrame->getFile());
            $this->assertStringNotContainsString('acme-hosting', (string) $scrubbedFrame->getAbsoluteFilePath());
        }
        $this->assertStringEndsWith('ReportSender.php', $frames[1]->getFile());
        $this->assertSame(42, $frames[1]->getLine());
        $this->assertSame('post', $frames[1]->getFunctionName());
    }

    public function test_ignores_exceptions_with_no_stacktrace(): void
    {
        $event = Event::createEvent();
        $event->setExceptions([new ExceptionDataBag(new RuntimeException('boom'))]);

        $this->assertFalse(SentryModule::isOwnEvent($event));
    }

    public function test_scrub_drops_body_query_string_headers_and_server_name(): void
    {
        Monkey\setUp();
        Functions\when('wp_parse_url')->alias('parse_url');
        $event = Event::createEvent();
        $event->setServerName('web-01.client.example');
        $event->setUser(UserDataBag::createFromUserIpAddress('203.0.113.9'));
        $event->setRequest([
            'url'          => 'https://client.example/wp-json/loopress/v1/x?token=secret&email=a@b.c',
            'method'       => 'POST',
            'query_string' => 'token=secret&email=a@b.c',
            'data'         => ['password' => 'hunter2'],
            'headers'      => ['Authorization' => 'Basic abc', 'Cookie' => 'wordpress_logged_in=1'],
            'cookies'      => ['wordpress_logged_in' => '1'],
            'env'          => ['REMOTE_ADDR' => '203.0.113.9'],
        ]);

        $scrubbed = SentryModule::scrub($event);

        $this->assertNull($scrubbed->getServerName());
        $this->assertNull($scrubbed->getUser());
        $this->assertSame(
            ['method' => 'POST', 'url' => '/wp-json/loopress/v1/x'],
            $scrubbed->getRequest()
        );
        Monkey\tearDown();
    }

    public function test_scrub_drops_sdk_added_os_runtime_and_modules(): void
    {
        $event = Event::createEvent();
        $event->setOsContext(new OsContext('Linux', null, null, 'Linux web-01.client.example 6.1.0'));
        $event->setRuntimeContext(new RuntimeContext('php', '8.2.0'));
        $event->setModules(['vendor/package' => '1.0.0']);

        $scrubbed = SentryModule::scrub($event);

        $this->assertNull($scrubbed->getOsContext());
        $this->assertNull($scrubbed->getRuntimeContext());
        $this->assertSame([], $scrubbed->getModules());
    }

    private function eventWithFrameFile(string $file): Event
    {
        $event = Event::createEvent();
        $event->setExceptions([
            new ExceptionDataBag(new RuntimeException('boom'), new Stacktrace([new Frame(null, $file, 42)])),
        ]);

        return $event;
    }
}
