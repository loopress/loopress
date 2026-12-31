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

$phpcs = 'php ' . escapeshellarg($root . '/vendor/bin/phpcs') . ' -s --standard=vendor/loopress/coding-standard/';
$tools = array(
    'phpstan'        => 'php ' . escapeshellarg($root . '/vendor/bin/phpstan') . ' analyse --no-progress --memory-limit=1G',
    'phpcs'          => $phpcs . 'ruleset.xml',
    'phpcs-security' => $phpcs . 'ruleset-security.xml',
);

// What each tool must report on each fixture project, nothing when it must pass.
$fixtures = array(
    'valid'   => array(),
    'invalid' => array(
        'phpstan'        => array('argument.type', 'property.nonObject'),
        'phpcs'          => array('WordPress.Security.EscapeOutput'),
        'phpcs-security' => array('WordPress.Security.EscapeOutput'),
    ),
    'untidy'  => array('phpcs' => array('Universal.Operators.StrictComparisons')),
);

foreach ($fixtures as $fixture => $reported) {
    $dir     = project($root, $fixture);
    $folders = array_filter(array('routes', 'hooks', 'snippets', 'blocks'), static fn (string $d): bool => is_dir($dir . '/' . $d));
    foreach ($tools as $name => $command) {
        // phpcs takes the folders as arguments, phpstan reads them from the preset.
        [$code, $output] = run($dir, 'phpstan' === $name ? $command : $command . ' ' . implode(' ', $folders));
        // A fixture must fail for its known errors, not for a broken setup.
        $expected = $reported[ $name ] ?? array();
        $missing  = array_filter($expected, static fn (string $rule): bool => ! str_contains($output, $rule));
        $ok       = array() === $expected ? 0 === $code : 0 !== $code && array() === $missing;
        echo ($ok ? 'ok   ' : 'FAIL ') . $fixture . ' ' . $name . "\n";
        if (! $ok) {
            $failures[] = $fixture . ' ' . $name;
            echo $output . "\n";
        }
    }
    exec('rm -rf ' . escapeshellarg($dir));
}

exit($failures === array() ? 0 : 1);
