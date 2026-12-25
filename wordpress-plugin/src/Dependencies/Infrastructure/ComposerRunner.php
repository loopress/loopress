<?php

declare(strict_types=1);

namespace Loopress\Dependencies\Infrastructure;

use Composer\Composer;
use Loopress\Dependencies\Exception\ComposerException;
use Loopress\Dependencies\Exception\ConcurrentOperationException;
use Loopress\Shared\DirectoryGuard;
use Symfony\Component\Console\Input\ArrayInput;
use Symfony\Component\Console\Output\BufferedOutput;

class ComposerRunner
{
    private const string LOCK_FILE = '.loopress.lock';

    // wp-admin asks for both each time the Dependencies tab opens: they wait for their turn. A change
    // waits for them too, but is refused right away while another change runs.
    private const array READ_COMMANDS = ['audit', 'outdated'];

    // What the holder of the lock wrote in it, `read` again once a change lets go. Same length, so that one overwrites the
    // other in place: the file never reads empty while two reads follow each other.
    private const string READ_MARK   = 'read';
    private const string CHANGE_MARK = 'edit';

    private const float READ_LOCK_TIMEOUT_SECONDS = 20.0;

    /** @var resource|null the lock exclusively() holds, its runs take it no second time */
    private $heldLock;

    /** @psalm-api built by the DI container */
    public function __construct(private readonly LoopressEnvironment $environment) {}

    /**
     * Holds the change lock over everything a change does around its Composer run: a sync writes the
     * manifest, moves folders aside, and cleans up, none of which another change may interleave with.
     *
     * @template T
     * @param callable(): T $change
     * @return T
     */
    public function exclusively(callable $change): mixed
    {
        $this->environment->ensureInitialized();

        $lockHandle     = $this->acquireLock(false);
        $this->heldLock = $lockHandle;
        try {
            return $change();
        } finally {
            $this->heldLock = null;
            $this->releaseLock($lockHandle);
        }
    }

    /**
     * @param string[] $args
     * @param array<string, mixed> $extraOptions
     * @return array{exit_code: int, output: string}
     */
    public function run(array $args, array $extraOptions = []): array
    {
        $this->environment->ensureInitialized();

        // Serialize Composer runs: two concurrent install/require/update operations on the
        // same working directory corrupt vendor/ and composer.lock.
        $isRead     = in_array($args[0] ?? null, self::READ_COMMANDS, true);
        $lockHandle = $this->heldLock === null ? $this->acquireLock($isRead) : null;

        // Composer needs HOME and COMPOSER_HOME; web processes often have neither.
        // They point inside the Loopress folder, never into sys_get_temp_dir(): on a shared host
        // the tmp folder is shared between tenants, and another tenant could plant a config.json
        // (extra repositories) or poison the download cache that the next run reads.
        // Save the previous values so a reused PHP worker isn't left with a modified env.
        $composerHome         = $this->ensureComposerHome();
        $previousHome         = getenv('HOME');
        $previousComposerHome = getenv('COMPOSER_HOME');
        $previousCacheDir     = getenv('COMPOSER_CACHE_DIR');
        // Composer's Application reads these via getenv() internally; there's no WP-native way
        // to configure a third-party library's environment, and the previous values are restored below.
        putenv('HOME=' . $composerHome); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.runtime_configuration_putenv -- Composer reads its home and cache directories from the environment, restored after the run
        putenv('COMPOSER_HOME=' . $composerHome); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.runtime_configuration_putenv -- Composer reads its home and cache directories from the environment, restored after the run
        // On Linux Composer may resolve its cache outside COMPOSER_HOME (XDG), so pin it.
        putenv('COMPOSER_CACHE_DIR=' . $composerHome . 'cache'); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.runtime_configuration_putenv -- Composer reads its home and cache directories from the environment, restored after the run

        // Composer installs can take well over the default 30 s execution limit.
        // set_time_limit may be disabled on some hosts; skip silently in that case.
        if (!str_contains((string) ini_get('disable_functions'), 'set_time_limit')) {
            set_time_limit(300); // phpcs:ignore Squiz.PHP.DiscouragedFunctions.Discouraged -- Composer installs take well over the default 30 s limit
        }

        try {
            $this->loadInstalledVersions();
            $inputDef = $this->buildInputDef($args, $extraOptions);

            $output = new BufferedOutput();
            $app    = new LoopressComposerApplication();
            $app->setAutoExit(false);

            $exitCode = $app->run(new ArrayInput($inputDef), $output);

            return ['exit_code' => $exitCode, 'output' => trim($output->fetch())];
        } finally {
            putenv($previousHome === false ? 'HOME' : "HOME={$previousHome}"); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.runtime_configuration_putenv -- Composer reads its home and cache directories from the environment, restored after the run
            putenv($previousComposerHome === false ? 'COMPOSER_HOME' : "COMPOSER_HOME={$previousComposerHome}"); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.runtime_configuration_putenv -- Composer reads its home and cache directories from the environment, restored after the run
            putenv($previousCacheDir === false ? 'COMPOSER_CACHE_DIR' : "COMPOSER_CACHE_DIR={$previousCacheDir}"); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.runtime_configuration_putenv -- Composer reads its home and cache directories from the environment, restored after the run
            if ($lockHandle !== null) {
                $this->releaseLock($lockHandle);
            }
        }
    }

    /**
     * Composer\InstalledVersions stays global (scoper.inc.php), so the first autoloader that maps it
     * loads it, and Composer calls it while it writes installed.json, after it replaced the packages'
     * folders. When a plugin it manages had registered its own autoloader in this request (Hello
     * Elementor requires Elementor's vendor/autoload.php even when Elementor is inactive), that
     * loader points into the folder Composer just removed: a fatal, and the sync fails every time.
     * Load the class from Composer's own sources first, the copy Composer writes into vendor/.
     */
    private function loadInstalledVersions(): void
    {
        if (class_exists(\Composer\InstalledVersions::class, false)) {
            return;
        }

        $composerSources = dirname((string) (new \ReflectionClass(Composer::class))->getFileName());
        require_once $composerSources . '/InstalledVersions.php';
    }

    // Composer's home and cache, under wp-content/loopress/ with the same guards as vendor/ (index
    // file, deny-all .htaccess). No auth.json is ever written. The cache holds the archives Composer
    // downloaded, which come from a private repository if the site owner configured one: under Nginx
    // (which ignores .htaccess) this folder is as exposed as vendor/, which holds the same sources.
    private function ensureComposerHome(): string
    {
        $dir = rtrim($this->environment->getLoopressDir(), '/') . '/.composer/';
        if (!is_dir($dir)) {
            mkdir($dir, 0755, true); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_mkdir -- a local directory under wp-content/, created outside wp-admin where WP_Filesystem is not set up
        }

        DirectoryGuard::writeIndexIfMissing($dir);
        DirectoryGuard::writeHtaccess($dir, LoopressEnvironment::VENDOR_HTACCESS);

        return $dir;
    }

    /**
     * Build the ArrayInput definition for a Composer command. Split out from run() so the fixed
     * hardening flags below are unit-testable without spinning up a real Composer\Application.
     *
     * @param string[] $args first element is the command, the rest are package arguments
     * @param array<string, mixed> $extraOptions
     * @return array<string, mixed>
     */
    private function buildInputDef(array $args, array $extraOptions): array
    {
        $args     = array_values($args);
        $command  = array_shift($args);
        $inputDef = ['command' => $command];

        // require/remove pass package names; update passes none.
        if ($args !== []) {
            $inputDef['packages'] = $args;
        }

        $inputDef['--working-dir']    = $this->environment->getLoopressDir();
        $inputDef['--no-interaction'] = true;
        $inputDef['--no-ansi']        = true;
        // Never run Composer scripts or event handlers. A dependency's post-install / post-update
        // hook, or a transitive composer-plugin, must not get code execution on the server just
        // because a package was installed. The plugin's own composer.json defines no scripts;
        // this is defence in depth for the sync / require paths.
        $inputDef['--no-scripts']     = true;
        // No Composer plugin ever runs on the server: wordpress-plugin/theme/muplugin packages are
        // placed by WordPressPackageInstaller, registered on the Composer instance itself.
        $inputDef['--no-plugins']     = true;

        foreach ($extraOptions as $key => $value) {
            $inputDef[$key] = $value;
        }

        return $inputDef;
    }

    /** @return resource */
    private function acquireLock(bool $isRead)
    {
        $lockPath   = $this->environment->getLoopressDir() . self::LOCK_FILE;
        $lockHandle = fopen($lockPath, 'c+'); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fopen -- a lock file: flock() needs a real handle, WP_Filesystem has none

        if ($lockHandle === false) {
            throw new ComposerException(esc_html("Failed to open lock file {$lockPath}"));
        }

        $deadline = microtime(true) + self::READ_LOCK_TIMEOUT_SECONDS;
        while (!flock($lockHandle, LOCK_EX | LOCK_NB)) {
            // The holder wrote what it is: a change does not wait for another change.
            $waits = $isRead || stream_get_contents($lockHandle, 4, 0) === self::READ_MARK;
            if ($waits && microtime(true) < $deadline) {
                usleep(100_000);
                continue;
            }

            fclose($lockHandle); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fclose -- closes the flock() handle opened above
            throw new ConcurrentOperationException(
                'Another Composer operation is already running on this site. Retry in a moment.'
            );
        }

        $this->writeMark($lockHandle, $isRead ? self::READ_MARK : self::CHANGE_MARK);

        return $lockHandle;
    }

    /**
     * A change takes its mark back before it lets go: the next holder has not written its own yet, and
     * a change that found it busy in between would take a read for a change.
     *
     * @param resource $lockHandle
     */
    private function releaseLock($lockHandle): void
    {
        $this->writeMark($lockHandle, self::READ_MARK);
        flock($lockHandle, LOCK_UN);
        fclose($lockHandle); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fclose -- closes the flock() handle opened by acquireLock()
    }

    /** @param resource $lockHandle */
    private function writeMark($lockHandle, string $mark): void
    {
        rewind($lockHandle);
        fwrite($lockHandle, $mark); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fwrite -- the lock file held by flock(), WP_Filesystem has no handle
        fflush($lockHandle);
    }
}
