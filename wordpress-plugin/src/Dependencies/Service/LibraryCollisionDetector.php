<?php

declare(strict_types=1);

namespace Loopress\Dependencies\Service;

use Loopress\Infrastructure\Narrow;

/**
 * Finds the site's libraries (wp-content/loopress/vendor/) whose classes are served by another
 * copy, another plugin's vendor/ most of the time. PHP has one class table per request and the
 * first autoloader that answers wins, so a hook requiring Guzzle 7 runs another plugin's Guzzle 6
 * when that plugin loaded it first, or registered its autoloader in front of ours.
 *
 * For each library: the classes of its namespaces already declared in this request and the file
 * that declares them, else the file the autoloader stack would load for a few classes of the
 * package, without loading them. A report, never a fix: it changes nothing on the site.
 */
final class LibraryCollisionDetector
{
    // Classes looked up per library at most, when none of its classes is declared yet.
    private const PROBES = 10;

    /**
     * @param callable(string): ?string $pluginName name of the plugin installed in that folder of wp-content/plugins/
     * @return list<array{package: string, version: string, class: string, file: string, owner: string, ownerVersion: ?string}>
     */
    public function detect(string $vendorDir, string $pluginDir, callable $pluginName): array
    {
        $vendorDir = $this->realDir($vendorDir);
        if ($vendorDir === null) {
            return [];
        }

        $declared   = array_merge(get_declared_classes(), get_declared_interfaces(), get_declared_traits());
        $collisions = [];

        foreach ($this->installedPackages($vendorDir . '/composer/installed.json') as $package) {
            $name       = Narrow::string($package['name'] ?? '');
            $namespaces = $this->namespaces($package);
            if ($name === '' || $namespaces === []) {
                continue;
            }

            $file = null;
            $class = $this->foreignDeclaredClass($declared, $namespaces, $vendorDir, $file)
                ?? $this->probeClass($vendorDir . '/' . $name, $package, $vendorDir, $file);
            if ($class === null || $file === null) {
                continue;
            }

            $collisions[] = [
                'package'      => $name,
                'version'      => Narrow::string($package['version'] ?? ''),
                'class'        => $class,
                'file'         => $this->displayPath($file, $pluginDir),
                'owner'        => $this->owner($file, $pluginDir, $pluginName),
                'ownerVersion' => $this->ownerVersion($file, $name),
            ];
        }

        return $collisions;
    }

    /**
     * A class of these namespaces already declared from a file outside our vendor/.
     *
     * @param list<class-string> $declared
     * @param list<string> $namespaces
     */
    private function foreignDeclaredClass(array $declared, array $namespaces, string $vendorDir, ?string &$file): ?string
    {
        foreach ($declared as $class) {
            foreach ($namespaces as $namespace) {
                if (!str_starts_with($class, $namespace)) {
                    continue;
                }

                $declaredIn = $this->fileOf($class);
                if ($declaredIn !== null && !$this->isUnder($declaredIn, $vendorDir)) {
                    $file = $declaredIn;

                    return $class;
                }
            }
        }

        return null;
    }

    /**
     * Asks the autoloader stack, in order, which file it would load for classes of the package,
     * without loading them: loading a class here can throw (Carbon's Doctrine types extend a
     * class of an optional package) or even fatal (a class of one copy implementing the interface
     * of the other), where the site itself never loads it. Composer's ClassLoader answers that
     * through findFile(), the loader every Composer-built plugin registers. Another kind of
     * autoloader cannot be asked: it is skipped, and only the classes it already loaded count.
     *
     * Several classes, not one: a class only the newer version has is served by ours even when
     * another plugin's autoloader answers first for the classes both versions have (seen with
     * Guzzle 7's BodySummarizer next to Guzzle 6).
     *
     * @param array<string, mixed> $package
     */
    private function probeClass(string $installPath, array $package, string $vendorDir, ?string &$file): ?string
    {
        foreach ($this->probeNames($installPath, $package) as $class) {
            $servedBy = $this->fileFromAutoloaders($class);
            if ($servedBy !== null && !$this->isUnder($servedBy, $vendorDir)) {
                $file = $servedBy;

                return $class;
            }
        }

        return null;
    }

    // The file the first Composer autoloader able to answer would load for that class.
    private function fileFromAutoloaders(string $className): ?string
    {
        foreach (spl_autoload_functions() as $autoloader) {
            if (!is_array($autoloader) || !is_object($autoloader[0]) || !method_exists($autoloader[0], 'findFile')) {
                continue;
            }

            $found = $autoloader[0]->findFile($className);
            if (is_string($found) && $found !== '') {
                return $this->real($found);
            }
        }

        return null;
    }

    /**
     * The class files at the top of each autoloaded folder of the package, named after their
     * file, at most PROBES of them. Lowercase files are skipped: functions.php and the like.
     *
     * @param array<string, mixed> $package
     * @return list<string>
     */
    private function probeNames(string $installPath, array $package): array
    {
        $names = [];
        foreach ($this->autoloadedFolders($installPath, $package) as [$dir, $prefix]) {
            $files = glob($dir . '/[A-Z]*.php');
            $files = $files === false ? [] : $files;
            sort($files);
            foreach ($files as $classFile) {
                $names[] = $prefix . basename($classFile, '.php');
            }
        }

        return array_slice($names, 0, self::PROBES);
    }

    /**
     * Each PSR-4 folder of the package with its namespace, and for PSR-0 the folder of the namespace.
     *
     * @param array<string, mixed> $package
     * @return list<array{string, string}>
     */
    private function autoloadedFolders(string $installPath, array $package): array
    {
        $autoload = Narrow::map($package['autoload'] ?? []);
        $folders  = [];
        foreach (['psr-4', 'psr-0'] as $standard) {
            foreach (Narrow::map($autoload[$standard] ?? []) as $namespace => $paths) {
                $namespace = (string) $namespace;
                $bare      = rtrim($namespace, '\\_');
                foreach ($namespace === '' ? [] : (array) $paths as $path) {
                    $dir       = rtrim($installPath . '/' . Narrow::string($path), '/');
                    $folders[] = $standard === 'psr-4'
                        ? [$dir, $namespace]
                        : [$dir . '/' . str_replace(['\\', '_'], '/', $bare), $bare . '\\'];
                }
            }
        }

        return $folders;
    }

    /**
     * @param array<string, mixed> $package
     * @return list<string> namespace prefixes, with their trailing separator
     */
    private function namespaces(array $package): array
    {
        $autoload   = Narrow::map($package['autoload'] ?? []);
        $namespaces = [];
        foreach (['psr-4', 'psr-0'] as $standard) {
            foreach (array_keys(Narrow::map($autoload[$standard] ?? [])) as $namespace) {
                $namespace = (string) $namespace;
                // A bare prefix ("" or "Foo" in PSR-0) would match unrelated classes.
                if (str_ends_with($namespace, '\\') && strlen($namespace) > 1) {
                    $namespaces[] = $namespace;
                }
            }
        }

        return $namespaces;
    }

    /** @return list<array<string, mixed>> */
    private function installedPackages(string $path): array
    {
        if (!is_file($path)) {
            return [];
        }

        // Local file, not a remote URL: wp_remote_get() doesn't apply here.
        $data = json_decode((string) file_get_contents($path), true); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_get_contents_file_get_contents
        if (!is_array($data)) {
            return [];
        }

        // Composer 2 wraps the list in "packages", Composer 1 wrote the bare list.
        $packages = isset($data['packages']) && is_array($data['packages']) ? $data['packages'] : $data;

        return array_values(array_filter(array_map(static fn(mixed $p): array => Narrow::map($p), $packages), static fn(array $p): bool => $p !== []));
    }

    /** @param class-string $className a class, interface or trait already declared */
    private function fileOf(string $className): ?string
    {
        $file = (new \ReflectionClass($className))->getFileName();

        return $file === false ? null : $this->real($file);
    }

    private function real(string $file): string
    {
        $real = realpath($file);

        return $real === false ? $file : $real;
    }

    private function isUnder(string $file, string $dir): bool
    {
        return str_starts_with($file, $dir . '/');
    }

    private function realDir(string $dir): ?string
    {
        $real = realpath($dir);

        return $real === false || !is_dir($real) ? null : rtrim($real, '/');
    }

    /** @param callable(string): ?string $pluginName */
    private function owner(string $file, string $pluginDir, callable $pluginName): string
    {
        $plugins = $this->realDir($pluginDir);
        if ($plugins !== null && $this->isUnder($file, $plugins)) {
            $slug = explode('/', substr($file, strlen($plugins) + 1))[0];

            return 'plugin "' . ($pluginName($slug) ?? $slug) . '"';
        }

        return $this->displayPath($file, $pluginDir);
    }

    // The version the other copy declares in its own vendor/composer/installed.json, when it has one.
    private function ownerVersion(string $file, string $name): ?string
    {
        $dir = dirname($file);
        for ($parent = dirname($dir); $dir !== $parent; $dir = $parent, $parent = dirname($dir)) {
            if (!is_file($dir . '/composer/installed.json')) {
                continue;
            }

            foreach ($this->installedPackages($dir . '/composer/installed.json') as $package) {
                $version = Narrow::string($package['version'] ?? '');
                if (($package['name'] ?? null) === $name && $version !== '') {
                    return $version;
                }
            }

            return null;
        }

        return null;
    }

    // Relative to wp-content/ when it is under it: never an absolute server path in a message.
    private function displayPath(string $file, string $pluginDir): string
    {
        $content = $this->realDir(dirname($pluginDir));
        if ($content !== null && $this->isUnder($file, $content)) {
            return basename($content) . '/' . substr($file, strlen($content) + 1);
        }

        return basename($file);
    }
}
