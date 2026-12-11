<?php

declare(strict_types=1);

// Every phpcs:ignore / phpcs:disable names the sniff it silences and says why, after " -- ":
//   file_get_contents($path); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_get_contents_file_get_contents -- a local file, not a URL
// phpcs has no "unused ignore" report, so the reason is what lets a reader judge one later.
// A whole category of files (tests/) is excluded in phpcs.xml.dist instead, never line by line.

$root  = dirname(__DIR__);
$paths = [];
foreach (['src', 'tests'] as $dir) {
    $files = new RecursiveIteratorIterator(new RecursiveDirectoryIterator("{$root}/{$dir}", FilesystemIterator::SKIP_DOTS));
    foreach ($files as $file) {
        if ($file instanceof SplFileInfo && $file->getExtension() === 'php') {
            $paths[] = $file->getPathname();
        }
    }
}
foreach (glob("{$root}/*.php") ?: [] as $file) {
    $paths[] = $file;
}

$sniffs = '[A-Za-z][\w.]*(?:,\s*[A-Za-z][\w.]*)*';
$bad    = [];
foreach ($paths as $path) {
    foreach (file($path) ?: [] as $i => $line) {
        if (preg_match('/phpcs:(ignore|disable)\b/', $line) === 1 && preg_match("/phpcs:(ignore|disable) {$sniffs} -- \\S/", $line) !== 1) {
            $bad[] = substr($path, strlen($root) + 1) . ':' . ($i + 1) . ': ' . trim($line);
        }
    }
}

if ($bad !== []) {
    fwrite(STDERR, "phpcs:ignore and phpcs:disable need the sniff code and a reason: `// phpcs:ignore Sniff.Code -- why`.\n");
    fwrite(STDERR, implode("\n", $bad) . "\n");
    exit(1);
}
