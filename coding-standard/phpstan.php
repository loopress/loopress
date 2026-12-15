<?php

declare(strict_types=1);

// Default resource folders that hold PHP (RESOURCE_DIR_DEFAULTS in the Loopress CLI). PHPStan
// fails on a path that does not exist and a project rarely has all of them, so only the folders
// present are analysed. A project that renamed a folder in loopress.json sets its own `paths`.
$paths = array();
foreach (array('routes', 'hooks', 'snippets', 'blocks') as $dir) {
    if (is_dir(getcwd() . '/' . $dir)) {
        $paths[] = $dir;
    }
}

return array('parameters' => array('paths' => $paths));
