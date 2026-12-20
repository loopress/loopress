<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Uninstall;

use Brain\Monkey\Functions;
use Loopress\Api\Infrastructure\ApiDirectory;
use Loopress\Apps\Infrastructure\AppsDirectory;
use Loopress\Blocks\BlocksDirectory;
use Loopress\Hooks\Infrastructure\HooksDirectory;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Uninstall\UninstallNoticeModule;
use Symfony\Component\Filesystem\Filesystem;

class UninstallNoticeModuleTest extends BrainMonkeyTestCase
{
    private UninstallNoticeModule $module;

    protected function setUp(): void
    {
        parent::setUp();
        Functions\stubTranslationFunctions();

        if (!defined('WP_CONTENT_DIR')) {
            define('WP_CONTENT_DIR', sys_get_temp_dir() . '/loopress-uninstall-test-' . getmypid());
        }
        (new Filesystem())->remove(WP_CONTENT_DIR . '/loopress');

        $this->module = new UninstallNoticeModule(new ApiDirectory(), new HooksDirectory(), new BlocksDirectory(), new AppsDirectory());
    }

    protected function tearDown(): void
    {
        (new Filesystem())->remove(WP_CONTENT_DIR . '/loopress');
        parent::tearDown();
    }

    public function test_boot_hooks_the_deactivate_dialog(): void
    {
        $this->module->boot();

        $this->assertNotFalse(has_action('admin_print_footer_scripts-plugins.php', [$this->module, 'renderDeactivateDialog']));
    }

    public function test_dialog_lists_the_counts_read_from_disk(): void
    {
        $fs   = new Filesystem();
        $root = WP_CONTENT_DIR . '/loopress/';
        $fs->dumpFile($root . 'api/hello.php', '<?php');
        $fs->dumpFile($root . 'api/orders/[id].php', '<?php');
        $fs->dumpFile($root . 'hooks/footer.php', '<?php');
        $fs->dumpFile($root . 'blocks/hero/block.json', '{}');
        $fs->mkdir($root . 'apps/shop');
        $fs->mkdir($root . 'apps/quiz');
        $fs->mkdir($root . 'vendor');
        Functions\expect('current_user_can')->with('delete_plugins')->andReturn(true);

        $this->assertSame(
            'Deleting Loopress also deletes 2 API routes, 1 hook, 1 block, 2 apps and the Composer vendor folder from wp-content/loopress/. Push again from Git to restore them.',
            $this->module->message(),
        );

        ob_start();
        $this->module->renderDeactivateDialog();
        $html = (string) ob_get_clean();
        $this->assertStringContainsString('<dialog', $html);
        $this->assertStringContainsString('2 API routes, 1 hook, 1 block, 2 apps and the Composer vendor folder', $html);
    }

    public function test_a_single_kind_is_listed_alone(): void
    {
        (new Filesystem())->dumpFile(WP_CONTENT_DIR . '/loopress/hooks/footer.php', '<?php');

        $this->assertSame(
            'Deleting Loopress also deletes 1 hook from wp-content/loopress/. Push again from Git to restore them.',
            $this->module->message(),
        );
    }

    public function test_dialog_is_absent_when_nothing_was_pushed(): void
    {
        (new Filesystem())->mkdir([WP_CONTENT_DIR . '/loopress/api', WP_CONTENT_DIR . '/loopress/apps']);
        Functions\expect('current_user_can')->with('delete_plugins')->andReturn(true);

        ob_start();
        $this->module->renderDeactivateDialog();
        $this->assertSame('', ob_get_clean());
        $this->assertNull($this->module->message());
    }

    public function test_dialog_is_absent_for_a_user_who_cannot_delete_plugins(): void
    {
        (new Filesystem())->dumpFile(WP_CONTENT_DIR . '/loopress/hooks/footer.php', '<?php');
        Functions\expect('current_user_can')->with('delete_plugins')->andReturn(false);

        ob_start();
        $this->module->renderDeactivateDialog();
        $this->assertSame('', ob_get_clean());
    }
}
