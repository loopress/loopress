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
    // One entry per open brace: true when it opens a class-like or function body. A declaration
    // is global when no such body is open, even inside an if block or a namespace block.
    $braces       = [];
    $pendingScope = false;
    $count        = count($tokens);
    $previous     = static function (int $i) use ($tokens): mixed {
        for ($k = $i - 1; $k >= 0; $k--) {
            if (!is_array($tokens[$k]) || !in_array($tokens[$k][0], [T_WHITESPACE, T_COMMENT, T_DOC_COMMENT], true)) {
                return $tokens[$k];
            }
        }

        return null;
    };
    $next = static function (int $i) use ($tokens, $count): array {
        for ($k = $i + 1; $k < $count; $k++) {
            $token = $tokens[$k];
            $skip  = is_array($token) && in_array($token[0], [T_WHITESPACE, T_COMMENT, T_DOC_COMMENT, T_AMPERSAND_NOT_FOLLOWED_BY_VAR_OR_VARARG], true);
            if (!$skip && $token !== '&') {
                return [$k, $token];
            }
        }

        return [$count, null];
    };
    $report = static function (string $kind, string $fqn) use (&$errors, $path, $prefix, $allowedClassesInSharedNs, $isPolyfillFile): void {
        if (str_starts_with($fqn, $prefix . '\\') || in_array($fqn, $allowedClassesInSharedNs, true) || str_starts_with($fqn, 'Symfony\Polyfill\\')) {
            return;
        }
        if ($isPolyfillFile($path)) {
            return;
        }
        $errors[] = "{$path}: unprefixed {$kind} {$fqn}";
    };
    for ($i = 0; $i < $count; $i++) {
        $t = $tokens[$i];
        if (!is_array($t)) {
            if ($t === ';') {
                $pendingScope = false; // `namespace X;`, an abstract method, `use function x;`
            } elseif ($t === '{') {
                $braces[]     = $pendingScope;
                $pendingScope = false;
            } elseif ($t === '}') {
                array_pop($braces);
            }
            continue;
        }
        if ($t[0] === T_CURLY_OPEN || $t[0] === T_DOLLAR_OPEN_CURLY_BRACES) {
            $braces[] = false;
            continue;
        }
        if ($t[0] === T_NAMESPACE) {
            $namespace = '';
            [, $name]  = $next($i);
            if (is_array($name) && in_array($name[0], [T_STRING, T_NAME_QUALIFIED], true)) {
                $namespace = $name[1];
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
        $before = $previous($i);
        $afterUseOrColons = is_array($before) && in_array($before[0], [T_USE, T_DOUBLE_COLON], true);
        $isClassLike      = in_array($t[0], [T_CLASS, T_INTERFACE, T_TRAIT, T_ENUM], true);
        if (($isClassLike || $t[0] === T_FUNCTION) && !$afterUseOrColons) {
            $global       = !in_array(true, $braces, true);
            $pendingScope = true;
            [, $name]     = $next($i);
            if ($global && is_array($name) && $name[0] === T_STRING) { // not an anonymous class or a closure
                $report($isClassLike ? 'class' : 'function', ltrim($namespace . '\\' . $name[1], '\\'));
            }
            continue;
        }
        if ($t[0] === T_CONST && !$afterUseOrColons && !in_array(true, $braces, true)) {
            [, $name] = $next($i);
            if (is_array($name) && $name[0] === T_STRING) {
                $report('constant', ltrim($namespace . '\\' . $name[1], '\\'));
            }
            continue;
        }
        // define('NAME', ...) declares a constant by its full name, wherever it runs.
        if ($t[0] === T_STRING && strtolower($t[1]) === 'define' && !(is_array($before) && in_array($before[0], [T_OBJECT_OPERATOR, T_DOUBLE_COLON, T_FUNCTION], true))) {
            [$k, $open] = $next($i);
            [, $name]   = $next($k);
            if ($open === '(' && is_array($name) && $name[0] === T_CONSTANT_ENCAPSED_STRING) {
                // Never relative to the file's namespace.
                $report('constant', ltrim(str_replace('\\\\', '\\', substr($name[1], 1, -1)), '\\'));
            }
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
