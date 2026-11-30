<?php
// Points Loopress' own code at the prefixed vendor (scoper.inc.php) by rewriting only the name
// tokens that start with a bundled library's root namespace. Every other byte is kept, comments
// included: PHP-Scoper reprints the files it processes, which drops or moves the phpcs:disable and
// phpcs:ignore annotations WordPress Plugin Check reads.
// Usage: php scripts/prefix-src.php <prefix> <installed.json> <file-or-dir>...
[, $prefix, $installedJson] = $argv;
$installed = json_decode((string) file_get_contents($installedJson), true, 512, JSON_THROW_ON_ERROR);
$roots = [];
foreach ($installed['packages'] ?? $installed as $package) {
    foreach (array_keys($package['autoload']['psr-4'] ?? []) as $namespace) {
        $roots[explode('\\', $namespace)[0]] = true;
    }
}
$keep = static fn(string $name): bool => in_array($name, ['Composer\Autoload\ClassLoader', 'Composer\InstalledVersions'], true)
    || str_starts_with($name, 'Symfony\Polyfill\\') || str_starts_with($name, $prefix . '\\');

$files = [];
foreach (array_slice($argv, 3) as $target) {
    if (is_dir($target)) {
        foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($target, FilesystemIterator::SKIP_DOTS)) as $file) {
            if (str_ends_with((string) $file, '.php')) {
                $files[] = (string) $file;
            }
        }
    } elseif (is_file($target)) {
        $files[] = $target;
    }
}

$changed = 0;
foreach ($files as $file) {
    $source = (string) file_get_contents($file);
    $out    = '';
    foreach (token_get_all($source) as $token) {
        if (is_array($token) && in_array($token[0], [T_NAME_QUALIFIED, T_NAME_FULLY_QUALIFIED], true)) {
            $name = ltrim($token[1], '\\');
            if (isset($roots[explode('\\', $name)[0]]) && !$keep($name)) {
                $token[1] = ($token[0] === T_NAME_FULLY_QUALIFIED ? '\\' : '') . $prefix . '\\' . $name;
            }
        }
        $out .= is_array($token) ? $token[1] : $token;
    }
    if ($out !== $source) {
        file_put_contents($file, $out);
        $changed++;
    }
}
fwrite(STDERR, "prefix-src: {$changed} files rewritten\n");
