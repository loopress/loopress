<?php

declare(strict_types=1);

// PHP-Scoper config for the packaged plugin (scripts/build-flavor.cjs, step 5c). Every bundled
// library, Composer included, moves under LoopressVendor\ so no other plugin's copy of the same
// library can be loaded in its place, and ours never in theirs.
// Kept global on purpose:
// - Loopress\ (our code, rewritten by scripts/prefix-src.php instead), WordPress (generated from php-stubs/wordpress-stubs) and constants.
// - Composer\Autoload\ClassLoader and Composer\InstalledVersions: Composer copies these two files
//   into the site's vendor/ and libraries call them by name. They are built to coexist across
//   copies, every Composer autoloader in WordPress already shares them.
// - Symfony\Polyfill\*: global functions and classes by design, guarded by function_exists().

use Isolated\Symfony\Component\Finder\Finder;

$stage = getenv('LOOPRESS_SCOPE_DIR') ?: __DIR__;
$wp    = json_decode((string) file_get_contents((string) getenv('LOOPRESS_WP_EXCLUDES')), true, 512, JSON_THROW_ON_ERROR);

return [
    'prefix'    => 'LoopressVendor',
    'output-dir' => $stage . '/.scoped',
    'finders'   => [
        Finder::create()->files()->ignoreVCS(true)->ignoreDotFiles(false)->in($stage . '/vendor')
            ->exclude(['bin']),
        Finder::create()->append([$stage . '/composer.json']),
    ],
    'exclude-namespaces' => ['Loopress', 'Symfony\Polyfill'],
    'exclude-classes'    => array_merge($wp['classes'], ['Composer\Autoload\ClassLoader', 'Composer\InstalledVersions']),
    'exclude-functions'  => $wp['functions'],
    'exclude-constants'  => array_merge($wp['constants'], ['/^[A-Z][A-Z0-9_]*$/']),
    'exclude-files'      => array_merge(
        // Polyfill bootstraps and stubs declare global symbols on purpose.
        array_map('strval', iterator_to_array(Finder::create()->files()->in($stage . '/vendor/symfony')->path('/^polyfill-[^\/]+\/(bootstrap.*\.php|Resources\/stubs\/)/'), false)),
        // Copied verbatim into the site's vendor/composer/ by Composer's AutoloadGenerator.
        [$stage . '/vendor/composer/composer/src/Composer/Autoload/ClassLoader.php', $stage . '/vendor/composer/composer/src/Composer/InstalledVersions.php'],
        // Our own copies of the same two files: the classmap maps their real names here. Scoped, the
        // global Composer\InstalledVersions only exists if another plugin happens to declare it.
        [$stage . '/vendor/composer/ClassLoader.php', $stage . '/vendor/composer/InstalledVersions.php'],
        // php-di's container template is text with inline PHP echo holes, no symbol: scoping breaks it.
        [$stage . '/vendor/php-di/php-di/src/Compiler/Template.php'],
    ),
    'patchers' => [
        // PHP-Scoper does not qualify an excluded class referenced from its own (now prefixed)
        // namespace: AutoloadGenerator says `new ClassLoader()`, meant as Composer\Autoload\ClassLoader.
        static function (string $filePath, string $prefix, string $contents): string {
            if (!str_ends_with($filePath, 'composer/composer/src/Composer/Autoload/AutoloadGenerator.php')) {
                return $contents;
            }

            $contents = preg_replace(
                '/^namespace ' . preg_quote($prefix, '/') . '\\\\Composer\\\\Autoload;$/m',
                "\\0\n\nuse Composer\\Autoload\\ClassLoader;",
                $contents,
                1,
            ) ?? $contents;

            // It also writes the real name of InstalledVersions into the site's classmap, as a string
            // PHP-Scoper took for one of ours.
            return str_replace("'{$prefix}\\Composer\\InstalledVersions'", "'Composer\\InstalledVersions'", $contents);
        },
    ],
    'expose-global-constants' => false,
    'expose-global-classes'   => false,
    'expose-global-functions' => false,
];
