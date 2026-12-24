<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Dependencies\Infrastructure;

use Loopress\Dependencies\Exception\ComposerException;
use Brain\Monkey\Functions;
use Loopress\Dependencies\Infrastructure\LoopressEnvironment;
use Loopress\Shared\Narrow;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Tests\Unit\DigsIntoArrays;
use Symfony\Component\Filesystem\Filesystem;

class LoopressEnvironmentTest extends BrainMonkeyTestCase
{
    use DigsIntoArrays;

    private string $tmpDir;

    protected function setUp(): void
    {
        parent::setUp();
        // File modifications allowed by default; the DISALLOW_FILE_MODS case overrides this.
        Functions\when('wp_is_file_mod_allowed')->justReturn(true);
        Functions\when('wp_is_writable')->justReturn(true);

        $this->tmpDir = sys_get_temp_dir() . '/loopress-test-' . uniqid();
        mkdir($this->tmpDir, 0755, true);

        // Make WP_CONTENT_DIR point to our temp dir so LoopressEnvironment uses it
        if (!defined('WP_CONTENT_DIR')) {
            define('WP_CONTENT_DIR', $this->tmpDir);
        }
    }

    protected function tearDown(): void
    {
        // WP_CONTENT_DIR is a constant so it keeps the first setUp's value across tests.
        // Always wipe the dx dir to prevent composer.json leaking between tests.
        $this->rrmdir(WP_CONTENT_DIR . '/loopress');
        $this->rrmdir($this->tmpDir);
        parent::tearDown();
    }

    // Bypasses writeComposerJson() (which always reasserts the LoopressLib\ autoload entry,
    // see the fix covered by test_writeComposerJson_does_not_let_its_own_write_undo_the_
    // migration_ensureInitialized_just_performed below) to fabricate a composer.json exactly
    // as a real site's would look if its file predates lib/'s introduction entirely: written
    // by code that never knew about this key, not by anything currently in this class.
    /** @param array<string, mixed> $json */
    private function writeLegacyComposerJson(LoopressEnvironment $env, array $json): void
    {
        file_put_contents($env->getLoopressDir() . 'composer.json', json_encode($json, JSON_PRETTY_PRINT));
    }

    private function rrmdir(string $dir): void
    {
        (new Filesystem())->remove($dir);
    }

    // ── getLoopressDir ─────────────────────────────────────────────────────────────

    public function test_getLoopressDir_ends_with_slash(): void
    {
        $env = new LoopressEnvironment();
        $this->assertStringEndsWith('/', $env->getLoopressDir());
    }

    public function test_getLoopressDir_contains_loopress_segment(): void
    {
        $env = new LoopressEnvironment();
        $this->assertStringContainsString('/loopress/', $env->getLoopressDir());
    }

    // ── ensureInitialized ─────────────────────────────────────────────────────

    public function test_ensureInitialized_creates_directory(): void
    {
        $env    = new LoopressEnvironment();
        $loopressDir  = $env->getLoopressDir();

        $this->assertDirectoryDoesNotExist($loopressDir);
        $env->ensureInitialized();
        $this->assertDirectoryExists($loopressDir);
    }

    public function test_ensureInitialized_writes_nothing_when_file_mods_are_disallowed(): void
    {
        Functions\when('wp_is_file_mod_allowed')->justReturn(false);
        $env = new LoopressEnvironment();

        $env->ensureInitialized();

        $this->assertDirectoryDoesNotExist($env->getLoopressDir());
        $this->assertFalse($env->needsLibAutoloadDump());
    }

    public function test_ensureInitialized_writes_nothing_when_wp_content_is_read_only(): void
    {
        Functions\when('wp_is_writable')->justReturn(false);
        $env = new LoopressEnvironment();

        $env->ensureInitialized();

        $this->assertDirectoryDoesNotExist($env->getLoopressDir());
        $this->assertFalse($env->needsLibAutoloadDump());
    }

    public function test_ensureInitialized_guards_a_writable_vendor_under_a_read_only_parent(): void
    {
        $env = new LoopressEnvironment();
        mkdir($env->getLoopressDir() . 'vendor', 0755, true);
        Functions\when('wp_is_writable')->alias(static fn (string $path): bool => str_ends_with($path, 'vendor/'));

        $env->ensureInitialized();

        $this->assertFileExists($env->getLoopressDir() . 'vendor/.htaccess');
        $this->assertFileDoesNotExist($env->getLoopressDir() . 'composer.json');
    }

    public function test_readComposerJsonRaw_throws_when_the_file_cannot_be_read(): void
    {
        $env = new LoopressEnvironment();
        mkdir($env->getLoopressDir(), 0755, true);
        // A socket exists but cannot be opened, even by root (chmod would not stop root).
        $socket = stream_socket_server('unix://' . $env->getLoopressDir() . 'composer.json');
        $this->assertNotFalse($socket);
        set_error_handler(static fn (): bool => true);

        try {
            $this->expectException(ComposerException::class);
            $env->readComposerJsonRaw();
        } finally {
            restore_error_handler();
            fclose($socket);
        }
    }

    public function test_ensureInitialized_creates_composer_json(): void
    {
        $env = new LoopressEnvironment();
        $env->ensureInitialized();

        $composerJson = $env->getLoopressDir() . 'composer.json';
        $this->assertFileExists($composerJson);
    }

    public function test_ensureInitialized_writes_valid_json(): void
    {
        $env = new LoopressEnvironment();
        $env->ensureInitialized();

        $json = $env->readComposerJson();
        $this->assertArrayHasKey('name', $json);
        $this->assertArrayHasKey('config', $json);
        $this->assertArrayNotHasKey('platform', self::arrayAt($json, 'config'));
    }

    public function test_ensureInitialized_sets_the_lib_autoload_entry_on_a_new_site(): void
    {
        $env = new LoopressEnvironment();
        $env->ensureInitialized();

        $json = $env->readComposerJson();
        $this->assertSame('lib/', self::at($json, 'autoload', 'psr-4', 'LoopressLib\\'));
    }

    public function test_ensureInitialized_does_not_flag_a_dump_for_a_new_site(): void
    {
        // The key is already correct from the moment composer.json is first written, no
        // stale generated autoloader to repair.
        $env = new LoopressEnvironment();
        $env->ensureInitialized();

        $this->assertFalse($env->needsLibAutoloadDump());
    }

    public function test_ensureInitialized_creates_the_lib_directory_with_an_anti_listing_index(): void
    {
        $env = new LoopressEnvironment();
        $env->ensureInitialized();

        $libDir = $env->getLoopressDir() . 'lib/';
        $this->assertDirectoryExists($libDir);
        $this->assertFileExists($libDir . 'index.php');
    }

    public function test_ensureInitialized_creates_the_vendor_directory_denying_http_access(): void
    {
        $env = new LoopressEnvironment();
        $env->ensureInitialized();

        $vendorDir = $env->getLoopressDir() . 'vendor/';
        $this->assertDirectoryExists($vendorDir);
        $this->assertFileExists($vendorDir . 'index.php');
        $this->assertStringContainsString('Require all denied', (string) file_get_contents($vendorDir . '.htaccess'));
    }

    public function test_ensureInitialized_migrates_a_composer_json_missing_the_lib_autoload_entry(): void
    {
        $env = new LoopressEnvironment();
        $env->ensureInitialized();

        // Simulate a site whose composer.json predates the lib/ autoload entry.
        $json = $env->readComposerJson();
        unset($json['autoload']);
        $this->writeLegacyComposerJson($env, $json);

        // ensureInitialized is memoized per instance (one run per request), so use a fresh
        // instance to simulate the next request: it should add the missing entry.
        $env2 = new LoopressEnvironment();
        $env2->ensureInitialized();

        $migrated = $env2->readComposerJson();
        $this->assertSame('lib/', self::at($migrated, 'autoload', 'psr-4', 'LoopressLib\\'));
    }

    public function test_needsLibAutoloadDump_is_true_right_after_migrating_an_existing_composer_json(): void
    {
        $env = new LoopressEnvironment();
        $env->ensureInitialized();
        $json = $env->readComposerJson();
        unset($json['autoload']);
        $this->writeLegacyComposerJson($env, $json);

        $env2 = new LoopressEnvironment();
        $env2->ensureInitialized();

        $this->assertTrue($env2->needsLibAutoloadDump());
    }

    public function test_needsLibAutoloadDump_resets_after_being_read_once(): void
    {
        $env = new LoopressEnvironment();
        $env->ensureInitialized();
        $json = $env->readComposerJson();
        unset($json['autoload']);
        $this->writeLegacyComposerJson($env, $json);

        $env2 = new LoopressEnvironment();
        $env2->ensureInitialized();

        $this->assertTrue($env2->needsLibAutoloadDump());
        $this->assertFalse($env2->needsLibAutoloadDump());
    }

    public function test_writeComposerJson_does_not_let_its_own_write_undo_the_migration_ensureInitialized_just_performed(): void
    {
        // Regression for the QA 7th-pass HIGH finding: ComposerService::sync() (the code
        // behind `lps composer push`) calls writeComposerJson() directly with the client's
        // raw composer.json, which never contains the LoopressLib\ entry (neither the `lps
        // composer init` scaffold nor a hand-written one would). writeComposerJson() calls
        // ensureInitialized() internally, which migrates a legacy file by writing the patched
        // JSON to disk via its own nested writeComposerJson() call -- but the outer call used
        // to immediately overwrite that patch with its own, unmigrated $json parameter.
        $bootstrap = new LoopressEnvironment();
        $bootstrap->ensureInitialized();
        $legacyJson = $bootstrap->readComposerJson();
        unset($legacyJson['autoload']);
        $this->writeLegacyComposerJson($bootstrap, $legacyJson);

        // A fresh instance, matching how each request gets its own LoopressEnvironment: the
        // bug only reproduces when ensureInitialized() hasn't already run on this instance,
        // since writeComposerJson() triggers it internally on first use.
        $env        = new LoopressEnvironment();
        $clientJson = ['name' => 'loopress/site-dependencies', 'require' => ['vendor/pkg' => '^1.0']];
        $env->writeComposerJson($clientJson);

        $written = $env->readComposerJson();
        $this->assertSame('lib/', self::at($written, 'autoload', 'psr-4', 'LoopressLib\\'));
        $this->assertSame('^1.0', self::at($written, 'require', 'vendor/pkg')); // caller's own content still lands
    }

    public function test_writeComposerJson_overrides_a_client_supplied_LoopressLib_mapping(): void
    {
        // LoopressLib\ is reserved: it must always point at lib/, the directory api/ files and
        // snippets share code through. A ??= only guards the key being absent, not a client
        // (ComposerService::sync(), i.e. `lps composer push`) explicitly setting it elsewhere.
        $env        = new LoopressEnvironment();
        $clientJson = ['name' => 'loopress/site-dependencies', 'autoload' => ['psr-4' => ['LoopressLib\\' => 'not-lib/']]];
        $env->writeComposerJson($clientJson);

        $written = $env->readComposerJson();
        $this->assertSame('lib/', self::at($written, 'autoload', 'psr-4', 'LoopressLib\\'));
    }

    public function test_writeComposerJson_writes_an_empty_require_as_an_object_composer_accepts(): void
    {
        $env = new LoopressEnvironment();
        $env->writeComposerJson(['name' => 'loopress/site-dependencies', 'require' => []]);

        $raw = (string) file_get_contents(WP_CONTENT_DIR . '/loopress/composer.json');
        $this->assertStringContainsString('"require": {}', $raw);
    }

    // ── WPackagist scaffold (plugin/theme lockfile) ─────────────────────────

    public function test_ensureInitialized_scaffolds_wpackagist_repo_on_a_new_site(): void
    {
        $env = new LoopressEnvironment();
        $env->ensureInitialized();
        $json = $env->readComposerJson();

        $this->assertSame([['type' => 'composer', 'url' => 'https://wpackagist.org']], $json['repositories']);
        $this->assertArrayHasKey('../plugins/{$name}/', self::arrayAt($json, 'extra', 'installer-paths'));
        $this->assertArrayHasKey('../themes/{$name}/', self::arrayAt($json, 'extra', 'installer-paths'));
        $this->assertNull(LoopressEnvironment::jsonGet($json, 'config', 'allow-plugins', 'composer/installers'));
        $this->assertArrayNotHasKey('composer/installers', Narrow::map($json['require'] ?? null));
    }

    public function test_ensureInitialized_migrates_a_composer_json_missing_the_wpackagist_scaffold(): void
    {
        $env = new LoopressEnvironment();
        $env->ensureInitialized();
        $json = $env->readComposerJson();
        $config = self::arrayAt($json, 'config');
        unset($json['repositories'], $json['extra'], $config['allow-plugins']);
        $json['config'] = $config;
        $this->writeLegacyComposerJson($env, $json);

        $env2 = new LoopressEnvironment();
        $env2->ensureInitialized();
        $migrated = $env2->readComposerJson();

        $this->assertSame([['type' => 'composer', 'url' => 'https://wpackagist.org']], $migrated['repositories']);
        $this->assertNull(LoopressEnvironment::jsonGet($migrated, 'config', 'allow-plugins', 'composer/installers'));
        $this->assertArrayNotHasKey('composer/installers', Narrow::map($migrated['require'] ?? null));
    }

    public function test_ensureInitialized_migration_removes_installers_left_by_an_earlier_scaffold(): void
    {
        $env = new LoopressEnvironment();
        $env->ensureInitialized();
        $json = $env->readComposerJson();
        $json = LoopressEnvironment::jsonSet($json, '^2.0', 'require', 'composer/installers');
        $json = LoopressEnvironment::jsonSet($json, true, 'config', 'allow-plugins', 'composer/installers');
        $json = LoopressEnvironment::jsonSet($json, '9.4.2', 'require', 'wpackagist-plugin/woocommerce');
        $this->writeLegacyComposerJson($env, $json);

        $env2 = new LoopressEnvironment();
        $env2->ensureInitialized();
        $migrated = $env2->readComposerJson();

        $this->assertArrayNotHasKey('composer/installers', Narrow::map($migrated['require'] ?? null));
        $this->assertNull(LoopressEnvironment::jsonGet($migrated, 'config', 'allow-plugins', 'composer/installers'));
        $this->assertSame('9.4.2', self::at($migrated, 'require', 'wpackagist-plugin/woocommerce'));
    }

    public function test_applyScaffold_is_idempotent(): void
    {
        $env  = new LoopressEnvironment();
        $once = $env->applyScaffold(['name' => 'x']);
        $this->assertSame($once, $env->applyScaffold($once));
    }

    public function test_applyScaffold_never_requires_installers(): void
    {
        $env = new LoopressEnvironment();
        $result = $env->applyScaffold(['require' => ['wpackagist-plugin/woocommerce' => '9.4.2']]);

        $this->assertArrayNotHasKey('composer/installers', self::arrayAt($result, 'require'));
        $this->assertNull(LoopressEnvironment::jsonGet($result, 'config', 'allow-plugins', 'composer/installers'));
    }

    public function test_applyScaffold_removes_installers_and_its_allow_plugins_entry(): void
    {
        $env = new LoopressEnvironment();
        $result = $env->applyScaffold([
            'require' => ['composer/installers' => '^2.0', 'monolog/monolog' => '^3.0'],
            'config'  => ['allow-plugins' => ['composer/installers' => true, 'other/plugin' => true]],
        ]);

        $this->assertSame(['monolog/monolog' => '^3.0'], self::arrayAt($result, 'require'));
        $this->assertSame(['other/plugin' => true], self::arrayAt($result, 'config', 'allow-plugins'));
    }

    public function test_applyScaffold_keeps_an_existing_wpackagist_repository(): void
    {
        $env = new LoopressEnvironment();
        $result = $env->applyScaffold([
            'repositories' => [['type' => 'composer', 'url' => 'https://wpackagist.org']],
        ]);
        $this->assertCount(1, self::arrayAt($result, 'repositories'));
    }

    public function test_managedPackageDir_maps_wpackagist_names_to_wp_content_dirs(): void
    {
        $env = new LoopressEnvironment();
        $this->assertSame(WP_CONTENT_DIR . '/plugins/woocommerce', $env->managedPackageDir('wpackagist-plugin/woocommerce'));
        $this->assertSame(WP_CONTENT_DIR . '/themes/generatepress', $env->managedPackageDir('wpackagist-theme/generatepress'));
        $this->assertNull($env->managedPackageDir('monolog/monolog'));
    }

    public function test_stageManagedDir_moves_the_folder_out_of_its_live_path(): void
    {
        $env = new LoopressEnvironment();
        $dir = WP_CONTENT_DIR . '/plugins/acme';
        mkdir($dir, 0755, true);
        file_put_contents($dir . '/plugin.php', '<?php // acme');

        $staged = $env->stageManagedDir('wpackagist-plugin/acme');
        $this->assertNotNull($staged);
        $this->assertFalse($env->managedDirExists('wpackagist-plugin/acme'));
        $this->assertFileExists($staged . '/plugin.php');
    }

    public function test_stageManagedDir_returns_null_when_nothing_is_installed(): void
    {
        $env = new LoopressEnvironment();
        $this->assertNull($env->stageManagedDir('wpackagist-plugin/does-not-exist'));
    }

    public function test_restoreStagedDir_moves_the_folder_back_with_its_original_content(): void
    {
        $env = new LoopressEnvironment();
        $dir = WP_CONTENT_DIR . '/plugins/acme';
        mkdir($dir, 0755, true);
        file_put_contents($dir . '/plugin.php', '<?php // acme');

        $staged = $env->stageManagedDir('wpackagist-plugin/acme');

        $this->assertNotNull($staged);
        $env->restoreStagedDir('wpackagist-plugin/acme', $staged);

        $this->assertTrue($env->managedDirExists('wpackagist-plugin/acme'));
        $this->assertFileExists($dir . '/plugin.php');

        // WP_CONTENT_DIR is a shared constant across the whole run (see setUp()); a restored
        // live directory, unlike a staged one under wp-content/loopress/, isn't swept by
        // tearDown(), so the next test to mkdir() this same path would collide with it.
        $this->rrmdir($dir);
    }

    // A Composer run that fails after partially extracting the replacement can leave a fresh,
    // incomplete directory at the live path; restoring the original must not collide with it.
    public function test_restoreStagedDir_clears_a_partial_reinstall_at_the_live_path_first(): void
    {
        $env = new LoopressEnvironment();
        $dir = WP_CONTENT_DIR . '/plugins/acme';
        mkdir($dir, 0755, true);
        file_put_contents($dir . '/plugin.php', '<?php // original');

        $staged = $env->stageManagedDir('wpackagist-plugin/acme');

        $this->assertNotNull($staged);
        mkdir($dir, 0755, true);
        file_put_contents($dir . '/partial.php', '<?php // half-installed');

        $env->restoreStagedDir('wpackagist-plugin/acme', $staged);

        $this->assertFileExists($dir . '/plugin.php');
        $this->assertFileDoesNotExist($dir . '/partial.php');

        $this->rrmdir($dir);
    }

    public function test_discardStagedDir_removes_the_staged_copy(): void
    {
        $env = new LoopressEnvironment();
        $dir = WP_CONTENT_DIR . '/plugins/acme';
        mkdir($dir, 0755, true);

        $staged = $env->stageManagedDir('wpackagist-plugin/acme');

        $this->assertNotNull($staged);
        $env->discardStagedDir($staged);

        $this->assertDirectoryDoesNotExist($staged);
    }

    public function test_ensureInitialized_leaves_an_existing_platform_php_alone(): void
    {
        $env = new LoopressEnvironment();
        $env->ensureInitialized();

        $json = $env->readComposerJson();
        $json = LoopressEnvironment::jsonSet($json, '8.0.0', 'config', 'platform', 'php');
        $env->writeComposerJson($json);

        // ensureInitialized is memoized per instance, so a fresh one simulates the next request.
        $env2 = new LoopressEnvironment();
        $env2->ensureInitialized();
        $this->assertSame('8.0.0', self::at($env2->readComposerJson(), 'config', 'platform', 'php'));
    }

    // ── deleteComposerLock ───────────────────────────────────────────────────

    public function test_deleteComposerLock_removes_the_file(): void
    {
        $env = new LoopressEnvironment();
        $env->ensureInitialized();
        $env->writeComposerLock('{"packages": []}');

        $this->assertNotNull($env->readComposerLock());
        $env->deleteComposerLock();
        $this->assertNull($env->readComposerLock());
    }

    public function test_deleteComposerLock_is_a_noop_when_file_missing(): void
    {
        $env = new LoopressEnvironment();
        $env->ensureInitialized();

        $env->deleteComposerLock();
        $this->assertNull($env->readComposerLock());
    }

    // ── readComposerJson / writeComposerJson ─────────────────────────────────

    public function test_readComposerJson_returns_empty_array_when_file_missing(): void
    {
        $env = new LoopressEnvironment();
        $this->assertSame([], $env->readComposerJson());
    }

    public function test_write_and_read_roundtrip(): void
    {
        $env = new LoopressEnvironment();
        mkdir($env->getLoopressDir(), 0755, true);

        $data = ['name' => 'test/package', 'require' => ['vendor/pkg' => '^1.0']];
        $env->writeComposerJson($data);

        $read = $env->readComposerJson();
        $this->assertSame('test/package', $read['name']);
        $this->assertSame('^1.0', self::at($read, 'require', 'vendor/pkg'));
    }

    // ── readComposerJsonRaw ───────────────────────────────────────────────────

    public function test_readComposerJsonRaw_returns_null_when_file_missing(): void
    {
        $env = new LoopressEnvironment();
        $this->assertNull($env->readComposerJsonRaw());
    }

    public function test_readComposerJsonRaw_returns_file_contents(): void
    {
        $env = new LoopressEnvironment();
        $env->ensureInitialized();
        $env->writeComposerJson(['name' => 'test/package']);

        $raw = $env->readComposerJsonRaw();
        $this->assertIsString($raw);
        $this->assertSame('test/package', self::at(json_decode($raw, true), 'name'));
    }

    // ── getAutoloadPath ───────────────────────────────────────────────────────

    public function test_getAutoloadPath_returns_null_when_file_missing(): void
    {
        $env = new LoopressEnvironment();
        $this->assertNull($env->getAutoloadPath());
    }

    public function test_getAutoloadPath_returns_path_when_file_exists(): void
    {
        $env    = new LoopressEnvironment();
        $loopressDir  = $env->getLoopressDir();
        mkdir($loopressDir . 'vendor', 0755, true);
        file_put_contents($loopressDir . 'vendor/autoload.php', '<?php');

        $this->assertSame($loopressDir . 'vendor/autoload.php', $env->getAutoloadPath());
    }
}
