<?php
// Fails the build when the packaged plugin would put a symbol in PHP's shared global space that
// another plugin could also define: every namespace declared under vendor/ must be under the
// prefix, every global class or function must be an allowed shared one, and Loopress' own code
// must not name a bundled library unprefixed (code or string literal). This is what keeps the
// prefixing true for the next dependency or Composer upgrade, not only for today's tree.
// Usage: php scripts/check-scoped.php <prefix> <stage-dir>
[, $prefix, $stage] = $argv;

// Shared on purpose, built to coexist across copies (see scoper.inc.php).
$allowedNamespaces = ['/^Symfony\\\\Polyfill(\\\\|$)/', '/^Composer\\\\Autoload$/', '/^Composer$/'];
$allowedClassesInSharedNs = ['Composer\Autoload\ClassLoader', 'Composer\InstalledVersions'];
// Polyfills declare PHP core symbols (global functions, Random\\, Pdo\\...), always behind
// class_exists()/function_exists()/PHP_VERSION_ID guards: shared by design.
$isPolyfillFile = static fn(string $f): bool => (bool) preg_match('#/vendor/symfony/polyfill-[^/]+/#', $f);
// Composer's generated autoloader: global ComposerAutoloaderInit<hash>/ComposerStaticInit<hash>,
// the hash comes from our own composer.json so it cannot meet another plugin's.
$isGeneratedAutoload = static fn(string $f): bool => (bool) preg_match('#/vendor/(autoload\.php|composer/(autoload_[a-z_]+|platform_check|installed)\.php)$#', $f);

$errors = [];
$files  = new RegexIterator(new RecursiveIteratorIterator(new RecursiveDirectoryIterator($stage . '/vendor', FilesystemIterator::SKIP_DOTS)), '/\.php$/');
foreach ($files as $file) {
    $path = (string) $file;
    if ($isGeneratedAutoload($path)) {
        continue;
    }
    $tokens    = token_get_all((string) file_get_contents($path));
    $namespace = '';
    $depth     = 0;
    $top       = 0; // brace depth of top-level declarations: 1 inside `namespace X { }`
    $pendingNs = false;
    $count     = count($tokens);
    for ($i = 0; $i < $count; $i++) {
        $t = $tokens[$i];
        if (!is_array($t)) {
            if ($t === ';' && $pendingNs) {
                $pendingNs = false;
                $top       = 0;
            }
            if ($t === '{') {
                $depth++;
            } elseif ($t === '}') {
                $depth--;
            }
            if ($t === '{' && $pendingNs) {
                $pendingNs = false;
                $top       = $depth;
            }
            continue;
        }
        if ($t[0] === T_CURLY_OPEN || $t[0] === T_DOLLAR_OPEN_CURLY_BRACES) {
            $depth++;
            continue;
        }
        if ($t[0] === T_NAMESPACE) {
            $pendingNs = true;
            $j = $i + 1;
            while (is_array($tokens[$j]) && $tokens[$j][0] === T_WHITESPACE) {
                $j++;
            }
            if (is_array($tokens[$j]) && in_array($tokens[$j][0], [T_STRING, T_NAME_QUALIFIED], true)) {
                $namespace = $tokens[$j][1];
                if (!str_starts_with($namespace . '\\', $prefix . '\\') && !$isPolyfillFile($path)) {
                    $shared = false;
                    foreach ($allowedNamespaces as $re) {
                        $shared = $shared || preg_match($re, $namespace);
                    }
                    if (!$shared) {
                        $errors[] = "{$path}: unprefixed namespace {$namespace}";
                    }
                }
            }
            continue;
        }
        // A class-like or function declared at the top level of a file (not a method, not a closure).
        $isClassLike = in_array($t[0], [T_CLASS, T_INTERFACE, T_TRAIT, T_ENUM], true);
        if (($isClassLike || $t[0] === T_FUNCTION) && $depth === $top) {
            $j = $i + 1;
            while (is_array($tokens[$j]) && in_array($tokens[$j][0], [T_WHITESPACE, T_COMMENT], true)) {
                $j++;
            }
            if (!is_array($tokens[$j]) || $tokens[$j][0] !== T_STRING) {
                continue; // anonymous class, closure, `Foo::class`
            }
            $prev = $i - 1;
            while ($prev >= 0 && is_array($tokens[$prev]) && $tokens[$prev][0] === T_WHITESPACE) {
                $prev--;
            }
            if ($prev >= 0 && is_array($tokens[$prev]) && $tokens[$prev][0] === T_DOUBLE_COLON) {
                continue;
            }
            $fqn = ltrim($namespace . '\\' . $tokens[$j][1], '\\');
            if (str_starts_with($fqn, $prefix . '\\') || in_array($fqn, $allowedClassesInSharedNs, true) || str_starts_with($fqn, 'Symfony\Polyfill\\')) {
                continue;
            }
            if ($namespace === '' && $isPolyfillFile($path)) {
                continue;
            }
            $errors[] = "{$path}: unprefixed " . ($isClassLike ? 'class' : 'function') . " {$fqn}";
        }
    }
}

// Loopress' own code: no unprefixed reference to a bundled library, in code or in a string.
$installed = json_decode((string) file_get_contents($stage . '/vendor/composer/installed.json'), true, 512, JSON_THROW_ON_ERROR);
$roots     = [];
foreach ($installed['packages'] ?? $installed as $package) {
    foreach (array_keys($package['autoload']['psr-4'] ?? []) as $ns) {
        $root = explode('\\', $ns)[0];
        if ($root !== $prefix) {
            $roots[$root] = true;
        }
    }
}
// After scoping, installed.json lists the prefixed namespaces: their second segment is the original root.
foreach ($installed['packages'] ?? $installed as $package) {
    foreach (array_keys($package['autoload']['psr-4'] ?? []) as $ns) {
        $parts = explode('\\', $ns);
        if ($parts[0] === $prefix && isset($parts[1]) && $parts[1] !== '') {
            $roots[$parts[1]] = true;
        }
    }
}
unset($roots['Loopress']);
$isShared = static fn(string $name): bool => in_array($name, $allowedClassesInSharedNs, true) || str_starts_with($name, 'Symfony\Polyfill\\');

$own = [$stage . '/uninstall.php', $stage . '/loopress.php'];
foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($stage . '/src', FilesystemIterator::SKIP_DOTS)) as $file) {
    if (str_ends_with((string) $file, '.php')) {
        $own[] = (string) $file;
    }
}
foreach ($own as $path) {
    if (!is_file($path)) {
        continue;
    }
    foreach (token_get_all((string) file_get_contents($path)) as $t) {
        if (!is_array($t)) {
            continue;
        }
        $names = [];
        if (in_array($t[0], [T_NAME_QUALIFIED, T_NAME_FULLY_QUALIFIED], true)) {
            $names[] = ltrim($t[1], '\\');
        } elseif ($t[0] === T_CONSTANT_ENCAPSED_STRING && preg_match_all('/\\\\{0,2}([A-Z][A-Za-z0-9_]*)\\\\{1,2}[A-Za-z_]/', $t[1], $m)) {
            foreach ($m[1] as $k => $root) {
                $names[] = str_replace('\\\\', '\\', trim(substr($t[1], strpos($t[1], $m[0][$k])), "'\"\\"));
            }
        }
        foreach ($names as $name) {
            $root = explode('\\', $name)[0];
            if (isset($roots[$root]) && !$isShared($name)) {
                $errors[] = "{$path}:{$t[2]}: unprefixed reference to bundled {$name}";
            }
        }
    }
}

if ($errors !== []) {
    fwrite(STDERR, "check-scoped: " . count($errors) . " unprefixed symbol(s) would be shared with other plugins:\n  " . implode("\n  ", array_slice($errors, 0, 50)) . "\n");
    exit(1);
}
fwrite(STDERR, "check-scoped: vendor/ and src/ isolated under {$prefix}\\\n");
