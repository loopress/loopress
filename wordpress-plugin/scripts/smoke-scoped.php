<?php
// Build smoke test of the packaged vendor/, alone, with no other plugin to mask a mistake: the
// shared Composer classes resolve under their real names, and (Full) the prefixed Composer can
// write a project's autoloader and installed versions, which a site's own vendor/ then loads.
// Offline: an empty project, no download. Usage: php scripts/smoke-scoped.php <prefix> <stage-dir> [--composer]
[, $prefix, $stage] = $argv;
$withComposer = in_array('--composer', $argv, true);
$step         = getenv('LOOPRESS_SMOKE_STEP');
$project      = (string) getenv('LOOPRESS_SMOKE_PROJECT');
if ($step === false) {
    // Each step in a fresh process: one PHP process can only ever load one copy of a class.
    $project = sys_get_temp_dir() . '/loopress-smoke-' . bin2hex(random_bytes(4));
    mkdir($project);
    file_put_contents($project . '/composer.json', '{"require":{}}');
    $steps = array_merge(['classes'], $withComposer ? ['composer', 'site'] : []);
    foreach ($steps as $next) {
        $cmd = 'LOOPRESS_SMOKE_STEP=' . $next . ' LOOPRESS_SMOKE_PROJECT=' . escapeshellarg($project) . ' '
            . escapeshellarg(PHP_BINARY) . ' ' . escapeshellarg(__FILE__) . ' ' . escapeshellarg($prefix) . ' ' . escapeshellarg($stage);
        passthru($cmd, $code);
        if ($code === 0 && $next === end($steps)) {
            foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($project, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST) as $f) {
                $f->isDir() ? rmdir((string) $f) : unlink((string) $f);
            }
            rmdir($project);
        }
        if ($code !== 0) {
            fwrite(STDERR, "smoke-scoped: step {$next} failed\n");
            exit(1);
        }
    }
    fwrite(STDERR, "smoke-scoped: ok\n");
    exit(0);
}
if ($step === 'site') {
    require_once $project . '/vendor/autoload.php';
    if (!class_exists(\Composer\InstalledVersions::class)) {
        fwrite(STDERR, "the site's generated autoloader does not load on its own\n");
        exit(1);
    }
    // Every file Composer generates for the site must name the real classes, never ours.
    foreach (glob($project . '/vendor/composer/*.php') ?: [] as $generated) {
        if (str_contains((string) file_get_contents($generated), $prefix)) {
            fwrite(STDERR, "the site's {$generated} names the {$prefix} prefix\n");
            exit(1);
        }
    }
    exit(0);
}
require_once $stage . '/vendor/autoload.php';
foreach (['Composer\Autoload\ClassLoader', 'Composer\InstalledVersions'] as $shared) {
    if (!class_exists($shared)) {
        fwrite(STDERR, "{$shared} does not resolve under its real name\n");
        exit(1);
    }
}
if ($step === 'composer') {
    putenv('COMPOSER_HOME=' . $project . '/.home');
    $app = $prefix . '\Composer\Console\Application';
    $in  = $prefix . '\Symfony\Component\Console\Input\ArrayInput';
    $out = $prefix . '\Symfony\Component\Console\Output\BufferedOutput';
    $a   = new $app();
    $a->setAutoExit(false);
    $o    = new $out();
    $code = $a->run(new $in(['command' => 'install', '--working-dir' => $project, '--no-interaction' => true, '--no-plugins' => true, '--no-scripts' => true]), $o);
    if ($code !== 0) {
        fwrite(STDERR, $o->fetch());
    }
    exit($code);
}
exit(0);
