<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Apps\Infrastructure;

use Loopress\Apps\Infrastructure\AppsDirectory;
use PHPUnit\Framework\TestCase;
use Symfony\Component\Filesystem\Filesystem;

class AppsDirectoryTest extends TestCase
{
    private string $tmpDir;

    protected function setUp(): void
    {
        parent::setUp();

        $this->tmpDir = sys_get_temp_dir() . '/loopress-apps-test-' . uniqid();
        mkdir($this->tmpDir, 0755, true);

        if (!defined('WP_CONTENT_DIR')) {
            define('WP_CONTENT_DIR', $this->tmpDir);
        }
    }

    protected function tearDown(): void
    {
        $this->rrmdir(WP_CONTENT_DIR . '/loopress');
        $this->rrmdir($this->tmpDir);
        parent::tearDown();
    }

    private function rrmdir(string $dir): void
    {
        (new Filesystem())->remove($dir);
    }

    // ── isValidAppName ──────────────────────────────────────────────────────

    public function test_isValidAppName_accepts_kebab_case(): void
    {
        $this->assertTrue(AppsDirectory::isValidAppName('search'));
        $this->assertTrue(AppsDirectory::isValidAppName('customer-portal'));
        $this->assertTrue(AppsDirectory::isValidAppName('a1'));
    }

    public function test_isValidAppName_rejects_uppercase_leading_or_trailing_hyphen_and_traversal(): void
    {
        $this->assertFalse(AppsDirectory::isValidAppName('Search'));
        $this->assertFalse(AppsDirectory::isValidAppName('-search'));
        $this->assertFalse(AppsDirectory::isValidAppName('search-'));
        $this->assertFalse(AppsDirectory::isValidAppName('..'));
        $this->assertFalse(AppsDirectory::isValidAppName('a/b'));
        $this->assertFalse(AppsDirectory::isValidAppName(''));
    }

    // ── isValidAssetPath ───────────────────────────────────────────────────

    public function test_isValidAssetPath_accepts_nested_hashed_assets(): void
    {
        $this->assertTrue(AppsDirectory::isValidAssetPath('index.html'));
        $this->assertTrue(AppsDirectory::isValidAssetPath('assets/index-9a597e0d.js'));
        $this->assertTrue(AppsDirectory::isValidAssetPath('assets/fonts/inter-latin.woff2'));
        $this->assertTrue(AppsDirectory::isValidAssetPath('favicon.ico'));
    }

    public function test_isValidAssetPath_rejects_executable_extensions(): void
    {
        $this->assertFalse(AppsDirectory::isValidAssetPath('shell.php'));
        $this->assertFalse(AppsDirectory::isValidAssetPath('assets/x.phtml'));
        $this->assertFalse(AppsDirectory::isValidAssetPath('assets/x.phar'));
        $this->assertFalse(AppsDirectory::isValidAssetPath('assets/noext'));
    }

    public function test_isValidAssetPath_rejects_path_traversal_and_absolute_paths(): void
    {
        $this->assertFalse(AppsDirectory::isValidAssetPath('../wp-config.php'));
        $this->assertFalse(AppsDirectory::isValidAssetPath('assets/../../evil.js'));
        $this->assertFalse(AppsDirectory::isValidAssetPath('/etc/passwd'));
        $this->assertFalse(AppsDirectory::isValidAssetPath('assets/..'));
    }

    // ── ensureExists ───────────────────────────────────────────────────────

    public function test_ensureExists_creates_dir_index_and_htaccess(): void
    {
        $dir = new AppsDirectory();
        $dir->ensureExists();

        $root = WP_CONTENT_DIR . '/loopress/apps/';
        $this->assertDirectoryExists($root);
        $this->assertFileExists($root . 'index.php');
        $this->assertStringContainsString('php_flag engine off', (string) file_get_contents($root . '.htaccess'));
    }

    public function test_ensureExistsIfMissing_creates_the_folder_then_leaves_the_htaccess_alone(): void
    {
        $dir  = new AppsDirectory();
        $root = WP_CONTENT_DIR . '/loopress/apps/';
        $dir->ensureExistsIfMissing();
        $this->assertStringContainsString('php_flag engine off', (string) file_get_contents($root . '.htaccess'));

        file_put_contents($root . '.htaccess', '# Loopress: older version');
        $dir->ensureExistsIfMissing();

        $this->assertSame('# Loopress: older version', file_get_contents($root . '.htaccess'));
    }

    public function test_ensureExistsIfMissing_restores_a_missing_index_php_next_to_an_existing_htaccess(): void
    {
        $dir  = new AppsDirectory();
        $root = WP_CONTENT_DIR . '/loopress/apps/';
        $dir->ensureExists();
        unlink($root . 'index.php');

        $dir->ensureExistsIfMissing();

        $this->assertFileExists($root . 'index.php');
    }

    // ── write / list / read / remove / delete ──────────────────────────────

    public function test_writeAsset_then_listAssets_reports_hash_and_size(): void
    {
        $dir = new AppsDirectory();
        $dir->writeAsset('search', 'assets/index-abc.js', 'console.log(1)');

        $assets = $dir->listAssets('search');

        $this->assertArrayHasKey('assets/index-abc.js', $assets);
        $this->assertSame(hash('sha256', 'console.log(1)'), $assets['assets/index-abc.js']['sha256']);
        $this->assertSame(14, $assets['assets/index-abc.js']['size']);
    }

    public function test_writeAsset_rejects_unsafe_path(): void
    {
        $dir = new AppsDirectory();

        $this->expectException(\InvalidArgumentException::class);
        $dir->writeAsset('search', '../evil.js', 'x');
    }

    public function test_readAsset_round_trips_and_returns_null_for_missing(): void
    {
        $dir = new AppsDirectory();
        $dir->writeAsset('search', 'assets/x.css', 'body{}');

        $this->assertSame('body{}', $dir->readAsset('search', 'assets/x.css'));
        $this->assertNull($dir->readAsset('search', 'assets/missing.css'));
        $this->assertNull($dir->readAsset('search', '../escape.css'));
    }

    public function test_readAsset_rejects_a_traversal_attempt_hidden_in_the_app_name(): void
    {
        $dir = new AppsDirectory();
        $dir->writeAsset('search', 'assets/x.css', 'body{}');

        $this->assertNull($dir->readAsset('..', 'assets/x.css'));
        $this->assertNull($dir->readAsset('../search', 'assets/x.css'));
        $this->assertNull($dir->readAsset('search/../..', 'assets/x.css'));
    }

    public function test_removeAsset_and_deleteApp(): void
    {
        $dir = new AppsDirectory();
        $dir->writeAsset('search', 'a.js', '1');
        $dir->writeAsset('search', 'b.js', '2');

        $dir->removeAsset('search', 'a.js');
        $this->assertArrayNotHasKey('a.js', $dir->listAssets('search'));
        $this->assertTrue($dir->hasApp('search'));

        $dir->deleteApp('search');
        $this->assertFalse($dir->hasApp('search'));
    }

    public function test_listAppNames_only_returns_valid_directories(): void
    {
        $dir = new AppsDirectory();
        $dir->writeAsset('search', 'a.js', '1');
        $dir->writeAsset('customer-portal', 'a.js', '1');
        mkdir(WP_CONTENT_DIR . '/loopress/apps/.hidden');

        $this->assertSame(['customer-portal', 'search'], $dir->listAppNames());
    }

    // ── writeCrossOriginPolicy ──────────────────────────────────────────────

    public function test_writeCrossOriginPolicy_writes_the_header_and_keeps_it_out_of_the_assets(): void
    {
        $dir = new AppsDirectory();
        $dir->writeAsset('search', 'index.js', 'x');

        $dir->writeCrossOriginPolicy('search', 'same-origin');

        $htaccess = (string) file_get_contents($dir->appPath('search') . '.htaccess');
        $this->assertStringContainsString('Header unset Cross-Origin-Resource-Policy', $htaccess);
        $this->assertStringContainsString('Header always set Cross-Origin-Resource-Policy "same-origin"', $htaccess);
        $this->assertSame(['index.js'], array_keys($dir->listAssets('search')));
    }

    public function test_writeCrossOriginPolicy_null_removes_the_file(): void
    {
        $dir = new AppsDirectory();
        $dir->writeAsset('search', 'index.js', 'x');
        $dir->writeCrossOriginPolicy('search', 'same-site');

        $dir->writeCrossOriginPolicy('search', null);

        $this->assertFileDoesNotExist($dir->appPath('search') . '.htaccess');
    }

    public function test_writeCrossOriginPolicy_refuses_an_unsupported_value(): void
    {
        $this->expectException(\InvalidArgumentException::class);

        (new AppsDirectory())->writeCrossOriginPolicy('search', "same-origin\"\nHeader set X y");
    }

    public function test_writeCrossOriginPolicy_leaves_an_app_htaccess_the_site_owner_manages(): void
    {
        $dir = new AppsDirectory();
        $dir->writeAsset('search', 'index.js', 'x');
        $file = $dir->appPath('search') . '.htaccess';
        file_put_contents($file, "# site rules\nRequire all denied\n");

        $this->assertFalse($dir->writeCrossOriginPolicy('search', 'same-origin'));
        $this->assertFalse($dir->writeCrossOriginPolicy('search', null));
        $this->assertSame("# site rules\nRequire all denied\n", file_get_contents($file));
    }
}
