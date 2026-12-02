<?php
// Lists the global classes, functions and constants WordPress declares, from php-stubs/wordpress-stubs
// (already a dev dependency), so PHP-Scoper never prefixes a reference to WordPress.
// Usage: php scripts/wordpress-excludes.php <wordpress-stubs.php> > <out.json>
$before = ['classes' => array_merge(get_declared_classes(), get_declared_interfaces(), get_declared_traits())];
require_once $argv[1];
$classes = array_values(array_diff(array_merge(get_declared_classes(), get_declared_interfaces(), get_declared_traits()), $before['classes']));
echo json_encode([
    'classes'   => $classes,
    'functions' => get_defined_functions()['user'],
    // Most WordPress constants are define()d inside functions (wp_initial_constants()), so read them from the source.
    'constants' => preg_match_all("/\\bdefine\\(\\s*'([A-Z0-9_]+)'/", (string) file_get_contents($argv[1]), $m) ? array_values(array_unique($m[1])) : [],
], JSON_PRETTY_PRINT);
