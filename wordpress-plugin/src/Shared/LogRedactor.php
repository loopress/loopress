<?php

declare(strict_types=1);

namespace Loopress\Shared;

/**
 * Removes known secrets, emails and IP addresses from log text, each replaced by a placeholder
 * naming its kind. Other personal data can remain (names, addresses, a secret of an unknown format
 * in a sentence): the result is never to be called clean or anonymous.
 *
 * When a pattern fails, the line it failed on is removed rather than returned as is. A line that
 * is a JSON object still is one afterwards.
 */
final class LogRedactor
{
    private const string UNCHECKED = '[line removed: could not be checked]';

    // Shorter values of the site's own secrets are left: a password `root` would erase the word
    // everywhere.
    private const int MIN_SECRET_LENGTH = 8;

    private const array WP_CONFIG_SECRETS = [
        'DB_PASSWORD' => 'db-password',
        'AUTH_KEY' => 'wp-config-key',
        'SECURE_AUTH_KEY' => 'wp-config-key',
        'LOGGED_IN_KEY' => 'wp-config-key',
        'NONCE_KEY' => 'wp-config-key',
        'AUTH_SALT' => 'wp-config-salt',
        'SECURE_AUTH_SALT' => 'wp-config-salt',
        'LOGGED_IN_SALT' => 'wp-config-salt',
        'NONCE_SALT' => 'wp-config-salt',
    ];

    // A name whose value is a secret, as in a query string, JSON, print_r() or `name=value`.
    private const string SECRET_NAME = '(?:[\w-]*(?:password|passwd|pwd|secret|token|api[_-]?key|private[_-]?key|nonce|credentials?)[\w-]*'
        . '|[\w-]*[_-](?:pass|key|salt)(?![\w-])|(?<=[?&])key|pass(?![\w-]))';

    // What PHP writes before a line of its log.
    public const string TIMESTAMP = '~^\[\d{1,2}-[A-Za-z]{3}-\d{4} ~';

    private const string KEY_BEGIN = '-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----';

    private const string KEY_END = '-----END[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----';

    // A log entry holding nothing but base64, or the end of a key.
    private const string KEY_LINE = '~^\[[^\]]*\] (?:PHP )?\s*(?:[A-Za-z0-9+/]{16,}={0,2}\s*$|[A-Za-z0-9+/=\s]*' . self::KEY_END . ')~D';

    // As wp_debug_backtrace_summary() writes it: `require('a.php'), WP->main, A::{closure}`.
    private const string CALLER = '~^ made by (?:(?:[\w\\\\{}@>:-]++(?:\(\'[^\'\n]*+\'\))?+)(?:, |\s*$))++$~D';

    // The authorization schemes whose name is kept, any other value is removed whole.
    private const string AUTH_SCHEME = '(?:Bearer|Basic|Token|ApiKey)[ \t]+';

    private const string AUTH_HEADER = 'Authorization["\']?\]?[ \t]*+(?>=>|[:=])[ \t]*+';

    /** @var array<string, string> each secret to remove, to its placeholder */
    private array $exact = [];

    /** @param array<string, string> $secrets the site's other secrets, by the kind to name them */
    public function __construct(array $secrets = [])
    {
        $values = [];
        foreach (self::WP_CONFIG_SECRETS as $constant => $kind) {
            $value = defined($constant) ? constant($constant) : null;
            if (is_string($value)) {
                $values[] = [$kind, $value];
            }
        }
        foreach ($secrets as $kind => $value) {
            $values[] = [$kind, $value];
        }

        foreach ($values as [$kind, $value]) {
            if (strlen($value) < self::MIN_SECRET_LENGTH) {
                continue;
            }

            // As written, as in JSON, and as in a URL.
            foreach ([$value, substr((string) json_encode($value), 1, -1), rawurlencode($value), urlencode($value)] as $form) { // phpcs:ignore WordPress.WP.AlternativeFunctions.json_encode_json_encode, WordPress.PHP.DiscouragedPHPFunctions.urlencode_urlencode -- the forms PHP code writes in a log (a query string writes a space as +), not an output
                if (strlen($form) >= self::MIN_SECRET_LENGTH) {
                    // Keeps the number of lines: redact() pairs them with the original ones.
                    $this->exact[$form] = "[redacted: {$kind}]" . str_repeat("\n", substr_count($form, "\n"));
                }
            }
        }
    }

    public function redact(string $text): string
    {
        $original = $this->blocks(explode("\n", $text));
        $redacted = explode("\n", $this->inline(implode("\n", $original)));

        $split = $this->linesOfSplitSecrets(implode("\n", $original));

        foreach ($redacted as $i => $line) {
            // Rebuilding it from the original would bring back what could not be checked.
            if ($line === self::UNCHECKED) {
                continue;
            }

            $source = $original[$i] ?? $line;
            // It would also bring back the part of a secret written over this line and the next.
            if (isset($split[$i]) && $this->json($source, true) !== null) {
                $redacted[$i] = self::UNCHECKED;
                continue;
            }

            $redacted[$i] = $this->json($source, $line !== $source) ?? $line;
        }

        return implode("\n", $redacted);
    }

    /**
     * The lines holding a part of a secret that covers several lines.
     *
     * @return array<int, true>
     */
    private function linesOfSplitSecrets(string $text): array
    {
        $lines = [];
        foreach (array_keys($this->exact) as $secret) {
            $secret = (string) $secret;
            $breaks = substr_count($secret, "\n");
            if ($breaks === 0) {
                continue;
            }

            $found = strpos($text, $secret);
            while ($found !== false) {
                $first = substr_count($text, "\n", 0, $found);
                foreach (range($first, $first + $breaks) as $line) {
                    $lines[$line] = true;
                }
                $found = strpos($text, $secret, $found + 1);
            }
        }

        return $lines;
    }

    /**
     * What covers more than one line: private keys and the query of a database error.
     *
     * @param list<string> $lines
     * @return list<string>
     */
    private function blocks(array $lines): array
    {
        $kept  = [];
        $inKey = false;
        $query = null;
        foreach ($lines as $line) {
            if ($inKey) {
                // A new log entry: the key never ended, what was logged was only its first line.
                // Unless the entry is itself a line of the key, written one entry per line.
                if (preg_match(self::TIMESTAMP, $line) !== 1 || preg_match(self::KEY_LINE, $line) === 1) {
                    $parts = preg_split('~' . self::KEY_END . '~', $line, 2);
                    if (is_array($parts) && isset($parts[1])) {
                        $inKey = false;
                        if ($parts[1] !== '') {
                            $kept[] = $parts[1];
                        }
                    }
                    continue;
                }
                $inKey = false;
            }

            // The window starts in the middle of a key: the base64 lines before its end belong to it.
            if (preg_match('~^[A-Za-z0-9+/=\s]*' . self::KEY_END . '~', $line) === 1) {
                while ($kept !== [] && preg_match('~^[A-Za-z0-9+/=]*\s*$~D', end($kept)) === 1) {
                    array_pop($kept);
                }
            }

            $line = preg_replace(
                ['~' . self::KEY_BEGIN . '.*?' . self::KEY_END . '~', '~^[A-Za-z0-9+/=\s]*' . self::KEY_END . '~'],
                '[redacted: private-key]',
                $line,
            ) ?? self::UNCHECKED;
            $opened = preg_replace('~' . self::KEY_BEGIN . '.*$~', '[redacted: private-key]', $line, -1, $count);
            if ($opened === null) {
                $line  = self::UNCHECKED;
                $inKey = true;
            } elseif ($count > 0) {
                $line  = $opened;
                $inKey = true;
            }

            // A query can cover several lines, up to the next log entry: ` made by ` can be part of
            // one of its values.
            if ($query !== null) {
                if (preg_match(self::TIMESTAMP, $line) !== 1) {
                    $query[] = $line;
                    continue;
                }
                array_push($kept, ...$this->databaseError($query));
                $query = null;
            }

            if (str_contains($line, 'WordPress database error ')) {
                $query = [$line];
                continue;
            }

            $kept[] = $line;
        }

        return $query === null ? $kept : [...$kept, ...$this->databaseError($query)];
    }

    /**
     * @param list<string> $lines one "WordPress database error" entry
     * @return list<string>
     */
    private function databaseError(array $lines): array
    {
        $entry = implode("\n", $lines);
        // MySQL quotes the values it refuses in its message.
        $entry = preg_replace('~((?:Duplicate entry|near|value:) )\'.*?\'(?= (?:for|at) )~s', "$1'?'", $entry);
        if ($entry === null || preg_match('~^(.*? for query )(.*)$~sD', $entry, $parts) !== 1) {
            return $entry === null || preg_last_error() !== PREG_NO_ERROR ? [self::UNCHECKED] : explode("\n", $entry);
        }

        // The caller follows the last ` made by `, the ones before it are in the query. There may be
        // none: what follows is only a caller when it reads as a list of functions, and is not in a
        // value that was cut before its closing quote.
        $end    = strrpos($parts[2], ' made by ');
        $caller = $end === false ? '' : substr($parts[2], $end);
        if (preg_match(self::CALLER, $caller) !== 1 || !SqlValues::endsOutside(substr($parts[2], 0, (int) $end))) {
            $end    = false;
            $caller = '';
        }
        $query = SqlValues::mask($end === false ? $parts[2] : substr($parts[2], 0, $end));

        return $query === null ? [self::UNCHECKED] : explode("\n", $parts[1] . $query . $caller);
    }

    // Everything found within one line.
    private function inline(string $text): string
    {
        $text = strtr($text, $this->exact);

        // Before the known formats: an argument cut by PHP would no longer look like one.
        $text = $this->replace(
            '~^((?:\[[^\]\n]*\] )?(?:PHP )?[ \t]*(?:#\d+ (?:eval\(\)\'d code|[^\'\n])*?(?:\]: |\(\d+\): )|PHP +\d+\. )[^(\'\n]*\()([^\n]*\'[^\n]*)$~m',
            static fn(array $m): string => ($m[1] ?? '') . (preg_replace("~'(?:.*')?~", "'[redacted: argument]'", $m[2] ?? '') ?? '[redacted: argument])'),
            $text,
        );

        foreach (CredentialPatterns::RULES as $rule => $pattern) {
            if ($rule === 'private-key') {
                continue;
            }

            // Several rules also match the character after the secret: those that capture after
            // `\b` hold the secret in their group, the others have it at the end of the match.
            $captured = preg_match('~\\\\b\((?!\?:|\?i)~', $pattern) === 1;
            $text     = $this->replace(
                $pattern,
                static function (array $m) use ($captured, $rule): string {
                    $match = $m[0] ?? '';
                    if ($captured && isset($m[1])) {
                        return str_replace($m[1], "[redacted: {$rule}]", $match);
                    }

                    $after = preg_match('~[^\w+/=-]$~D', $match) === 1 ? substr($match, -1) : '';

                    return "[redacted: {$rule}]" . $after;
                },
                $text,
            );
        }

        $patterns = [
            'authorization' => [
                '~(' . self::AUTH_HEADER . '["\']?' . self::AUTH_SCHEME . ')(?!\[)[^\s"\',;)\]}]+~i',
                // No known scheme: up to the closing quote, or the end of the line.
                '~(' . self::AUTH_HEADER . '(["\']))(?!\[redacted|' . self::AUTH_SCHEME . ')(?:(?!\2)[^\n])+(?=\2)~i',
                '~(' . self::AUTH_HEADER . ')(?![ \t"\'\[]|' . self::AUTH_SCHEME . ')[^\r\n]+~i',
                '~(\bBearer[ \t]+)[A-Za-z0-9._\~+/=-]{16,}~',
            ],
            'jwt' => ['~()\beyJ[A-Za-z0-9_-]{4,}\.eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*~'],
            'url-credentials' => ['~(://)[^/\s"\'?#]*:[^/\s"\'?#]*(?=@)~'],
            'password-hash' => ['~()(?:\$[PH]\$[./0-9A-Za-z]{31}|(?:\$wp)?\$2[aby]\$\d\d\$[./0-9A-Za-z]{53}|\$argon2(?:id|i|d)\$[^\s"\']+)~'],
            'secret-value' => [
                // Quoted, then quoted in JSON held in a string (`\"`), then bare.
                '~((?<![\w-])' . self::SECRET_NAME . '["\']?\]?[ \t]*(?:=>|=|:(?!:))[ \t]*(["\']))(?!\[redacted)(?:\\\\[^\n]|(?!\2)[^\\\\\n])+(?=\2)~i',
                '~((?<![\w-])' . self::SECRET_NAME . '\\\\"[ \t]*:[ \t]*\\\\")(?!\[redacted)(?:(?!\\\\")[^\n])+(?=\\\\")~i',
                '~((?<![\w-])' . self::SECRET_NAME . '["\']?\]?(?:[ \t]*(?:=>|:(?!:))[ \t]*|[ \t]+=[ \t]+|=))(?!\[|\?|(?:null|true|false|Array)\b)[^\s&"\',;()\[\]{}<>\\\\]+~i',
            ],
            'email' => ['~()(?<![\w.%+-])[\w.%+-]+(?:@|%40)(?!\dx\.)(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}~'],
        ];
        foreach ($patterns as $kind => $list) {
            foreach ($list as $pattern) {
                $text = $this->replace($pattern, static fn(array $m): string => ($m[1] ?? '') . "[redacted: {$kind}]", $text);
            }
        }

        // IPv6, then checked: `12:30:45` and `Class::add` are not addresses.
        $text = $this->replace(
            '~(?<![\w:.])(?=[0-9A-Fa-f]{0,4}:[0-9A-Fa-f]{0,4}:)[0-9A-Fa-f:]{2,45}(?:(?:\d{1,3}\.){3}\d{1,3})?(?![\w:]|\.\d)~',
            fn(array $m): string => $this->isIpv6($m[0] ?? '') ? '[redacted: ip-address]' : $m[0] ?? '',
            $text,
        );

        // IPv4, but not `Chrome/120.0.0.0`.
        return $this->replace(
            '~(?<![\w.-])(?<![A-Za-z]/)(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?!\w|\.\d)~',
            static fn(): string => '[redacted: ip-address]',
            $text,
        );
    }

    // Eight groups of hexadecimal digits, or fewer with one `::`. A final IPv4 counts for two.
    // Not filter_var(): the plugin does not require ext-filter.
    private function isIpv6(string $address): bool
    {
        $address = preg_replace('~(?<=:)(?:\d{1,3}\.){3}\d{1,3}$~D', '0:0', $address) ?? '';
        $halves  = explode('::', $address);
        $groups  = [];
        foreach ($halves as $half) {
            if ($half !== '') {
                array_push($groups, ...explode(':', $half));
            }
        }

        foreach ($groups as $group) {
            if (preg_match('~^[0-9A-Fa-f]{1,4}$~D', $group) !== 1) {
                return false;
            }
        }

        return match (count($halves)) {
            1 => count($groups) === 8,
            2 => count($groups) < 8,
            default => false,
        };
    }

    /**
     * preg_replace_callback() over the whole text, the fastest. When it fails, line by line, and
     * the lines it still fails on are removed.
     *
     * @param non-empty-string $pattern
     * @param callable(array<array-key, string>): string $callback
     */
    private function replace(string $pattern, callable $callback, string $text): string
    {
        $result = preg_replace_callback($pattern, $callback, $text);
        if ($result !== null) {
            return $result;
        }

        return implode("\n", array_map(
            static fn(string $line): string => preg_replace_callback($pattern, $callback, $line) ?? self::UNCHECKED,
            explode("\n", $text),
        ));
    }

    // A JSON line, replaced again value by value: it still parses, a secret name is known from its
    // key, and a value is read without its escapes. Null for any other line, and for one where
    // nothing was removed either way, which is left as written.
    private function json(string $line, bool $changed): ?string
    {
        if (!str_starts_with(ltrim($line), '{')) {
            return null;
        }

        $data = json_decode($line);
        if (!is_object($data)) {
            return null;
        }

        $json = $this->encode($this->value($data, ''));
        if ($json === false) {
            return self::UNCHECKED;
        }

        return $changed || $json !== $this->encode($data) ? $json : null;
    }

    private function encode(mixed $data): string|false
    {
        return json_encode($data, JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION); // phpcs:ignore WordPress.WP.AlternativeFunctions.json_encode_json_encode -- decoded from a JSON line, a failure is handled
    }

    private function value(mixed $value, string $name): mixed
    {
        // A pattern that fails counts as a match: the value could not be checked.
        $secret = preg_match('~^' . self::SECRET_NAME . '$~i', $name) !== 0;
        if ((is_int($value) || is_float($value)) && $secret) {
            return '[redacted: secret-value]';
        }

        // A number can hold one of the site's secrets, made of digits only.
        if (is_int($value) || is_float($value)) {
            $written  = (string) $this->encode($value);
            $replaced = strtr($written, $this->exact);

            return $replaced === $written ? $value : $replaced;
        }

        if (is_string($value)) {
            if ($value !== '' && $secret) {
                return '[redacted: secret-value]';
            }

            if ($value !== '' && preg_match('~authorization$~i', $name) !== 0) {
                return '[redacted: authorization]';
            }

            return $this->inline(implode("\n", $this->blocks(explode("\n", $value))));
        }

        if (is_object($value)) {
            $copy = new \stdClass();
            foreach (get_object_vars($value) as $key => $child) {
                $copy->{$this->inline((string) $key)} = $this->value($child, (string) $key);
            }

            return $copy;
        }

        return is_array($value) ? array_map(fn(mixed $child): mixed => $this->value($child, $name), $value) : $value;
    }
}
