<?php

declare(strict_types=1);

// Runs the preset the way a project does: a copy of each fixture project with a vendor/ link to
// this package's dependencies, PHPStan and PHPCS started from its root.
// php tests/run.php

$root     = dirname(__DIR__);
$failures = array();

function run(string $cwd, string $command): array
{
    $process = proc_open($command, array(1 => array('pipe', 'w'), 2 => array('pipe', 'w')), $pipes, $cwd);
    $output  = stream_get_contents($pipes[1]) . stream_get_contents($pipes[2]);
    return array(proc_close($process), $output);
}

function project(string $root, string $fixture): string
{
    $dir = sys_get_temp_dir() . '/loopress-cs-' . $fixture . '-' . getmypid();
    exec('rm -rf ' . escapeshellarg($dir));
    mkdir($dir);
    exec('cp -R ' . escapeshellarg($root . '/tests/fixtures/' . $fixture) . '/. ' . escapeshellarg($dir));
    // The preset sits where a project installs it: vendor/loopress/coding-standard.
    mkdir($dir . '/vendor/loopress', 0777, true);
    foreach (glob($root . '/vendor/*', GLOB_ONLYDIR) as $vendor) {
        if (basename($vendor) !== 'loopress') {
            symlink($vendor, $dir . '/vendor/' . basename($vendor));
        }
    }
    symlink($root . '/vendor/autoload.php', $dir . '/vendor/autoload.php');
    symlink($root . '/vendor/loopress/php-attributes', $dir . '/vendor/loopress/php-attributes');
    symlink($root, $dir . '/vendor/loopress/coding-standard');
    file_put_contents(
        $dir . '/phpstan.neon',
        "includes:\n    - vendor/loopress/coding-standard/phpstan.neon.dist\n"
    );
    return $dir;
}

$tools = array(
    'phpstan' => 'php ' . escapeshellarg($root . '/vendor/bin/phpstan') . ' analyse --no-progress --memory-limit=1G',
    'phpcs'   => 'php ' . escapeshellarg($root . '/vendor/bin/phpcs') . ' -s --standard=vendor/loopress/coding-standard/ruleset.xml --extensions=php',
);

$reported = array('phpstan' => 'argument.type', 'phpcs' => 'WordPress.Security.EscapeOutput');

foreach (array('valid' => 0, 'invalid' => 1) as $fixture => $expected) {
    $dir = project($root, $fixture);
    foreach ($tools as $name => $command) {
        $folders = array_filter(array('routes', 'hooks', 'snippets', 'blocks'), static fn (string $d): bool => is_dir($dir . '/' . $d));
        // phpcs takes the folders as arguments, phpstan reads them from the preset.
        [$code, $output] = run($dir, 'phpcs' === $name ? $command . ' ' . implode(' ', $folders) : $command);
        // The invalid fixture must fail for its known error, not for a broken setup.
        $ok = 0 === $expected ? 0 === $code : 0 !== $code && str_contains($output, $reported[ $name ]);
        echo ($ok ? 'ok   ' : 'FAIL ') . $fixture . ' ' . $name . "\n";
        if (! $ok) {
            $failures[] = $fixture . ' ' . $name;
            echo $output . "\n";
        }
    }
    exec('rm -rf ' . escapeshellarg($dir));
}

exit($failures === array() ? 0 : 1);
