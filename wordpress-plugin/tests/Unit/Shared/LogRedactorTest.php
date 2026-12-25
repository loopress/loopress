<?php

declare(strict_types=1);

// phpcs:disable Generic.Strings.UnnecessaryStringConcat.Found -- tokens built from pieces, secret scanning would block a whole one
// phpcs:disable WordPress.PHP.IniSet.Risky -- makes a pattern fail, in a test running in its own process

namespace Loopress\Tests\Unit\Shared;

use Loopress\Shared\CredentialPatterns;
use Loopress\Shared\LogRedactor;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunInSeparateProcess;
use PHPUnit\Framework\TestCase;

final class LogRedactorTest extends TestCase
{
    private static function r(string $unit, int $length): string
    {
        return substr(str_repeat($unit, $length), 0, $length);
    }

    // Built from pieces: a whole token in the source would be blocked by secret scanning.
    /** @return array<string, string> */
    private static function samples(): array
    {
        return [
            '1password-secret-key' => 'A3-' . self::r('A1', 6) . '-' . self::r('A1', 11) . '-' . self::r('A1', 5) . '-' . self::r('A1', 5) . '-' . self::r('A1', 5),
            '1password-service-account-token' => 'ops_' . 'eyJ' . self::r('a1B', 250),
            'adobe-client-secret' => 'p8e-' . self::r('a1', 32),
            'age-secret-key' => 'AGE-SECRET-' . 'KEY-1' . self::r('QPZ', 58),
            'airtable-personnal-access-token' => 'pat' . self::r('a1B', 14) . '.' . self::r('0af9', 64),
            'alibaba-access-key-id' => 'LTAI' . self::r('a1', 20),
            'anthropic-admin-api-key' => 'sk-ant-' . 'admin01-' . self::r('a1B', 93) . 'AA',
            'anthropic-api-key' => 'sk-ant-' . 'api03-' . self::r('a1B', 93) . 'AA',
            'artifactory-api-key' => 'AKC' . 'p' . self::r('a1B', 69),
            'artifactory-reference-token' => 'cmV' . 'md' . self::r('a1B', 59),
            'authress-service-client-access-key' => 'sc_' . self::r('a1', 10) . '.' . self::r('a1', 5) . '.acc_' . self::r('a1', 12) . '.' . self::r('a1', 40),
            'aws-access-token' => 'AKI' . 'A' . self::r('AB', 16),
            'aws-amazon-bedrock-api-key-long-lived' => 'ABS' . 'K' . self::r('a1B', 120),
            'aws-amazon-bedrock-api-key-short-lived' => 'bedrock-api-key-' . 'YmVkcm9jay5hbWF6b25hd3MuY29t',
            'clickhouse-cloud-api-secret-key' => '4b1' . 'd' . self::r('a1B', 38),
            'clojars-api-token' => 'CLOJARS' . '_' . self::r('a1', 60),
            'cloudflare-origin-ca-key' => 'v1.0-' . self::r('0af9', 24) . '-' . self::r('0af9', 146),
            'databricks-api-token' => 'da' . 'pi' . self::r('0af9', 32),
            'digitalocean-access-token' => 'doo' . '_v1_' . self::r('0af9', 64),
            'digitalocean-pat' => 'dop' . '_v1_' . self::r('0af9', 64),
            'digitalocean-refresh-token' => 'dor' . '_v1_' . self::r('0af9', 64),
            'doppler-api-token' => 'dp.' . 'pt.' . self::r('a1', 43),
            'duffel-api-token' => 'duffel_' . 'test_' . self::r('a1', 43),
            'dynatrace-api-token' => 'dt0c' . '01.' . self::r('a1', 24) . '.' . self::r('a1', 64),
            'easypost-api-token' => 'EZ' . 'AK' . self::r('a1', 54),
            'easypost-test-api-token' => 'EZ' . 'TK' . self::r('a1', 54),
            'facebook-page-access-token' => 'EA' . 'AM' . self::r('a1', 110),
            'flutterwave-secret-key' => 'FLWSECK' . '_TEST-' . self::r('a1', 32) . '-X',
            'flutterwave-encryption-key' => 'FLWSECK' . '_TEST-' . self::r('a1', 12),
            'flutterwave-public-key' => 'FLWPUBK' . '_TEST-' . self::r('a1', 32) . '-X',
            'flyio-access-token' => 'fo1' . '_' . self::r('a1B', 43),
            'frameio-api-token' => 'fio' . '-u-' . self::r('a1', 64),
            'gcp-api-key' => 'AI' . 'za' . self::r('a1B', 35),
            'github-app-token' => 'gh' . 's_' . self::r('a1B', 36),
            'github-fine-grained-pat' => 'github' . '_pat_' . self::r('a1B', 82),
            'github-oauth' => 'gh' . 'o_' . self::r('a1B', 36),
            'github-pat' => 'gh' . 'p_' . self::r('a1B', 36),
            'github-refresh-token' => 'gh' . 'r_' . self::r('a1B', 36),
            'gitlab-cicd-job-token' => 'glc' . 'bt-' . self::r('a1', 3) . '_' . self::r('a1B', 20),
            'gitlab-deploy-token' => 'gldt' . '-' . self::r('a1B', 20),
            'gitlab-feature-flag-client-token' => 'glffct' . '-' . self::r('a1B', 20),
            'gitlab-feed-token' => 'glft' . '-' . self::r('a1B', 20),
            'gitlab-incoming-mail-token' => 'glimt' . '-' . self::r('a1B', 25),
            'gitlab-kubernetes-agent-token' => 'glagent' . '-' . self::r('a1B', 50),
            'gitlab-oauth-app-secret' => 'gloas' . '-' . self::r('a1B', 64),
            'gitlab-pat-routable' => 'glpat' . '-' . self::r('a1B', 30) . '.' . self::r('a1', 9),
            'gitlab-pat' => 'glpat' . '-' . self::r('a1B', 20),
            'gitlab-ptt' => 'glptt' . '-' . self::r('0af9', 40),
            'gitlab-rrt' => 'GR134' . '8941' . self::r('a1B', 20),
            'gitlab-runner-authentication-token-routable' => 'glrt' . '-t1_' . self::r('a1B', 30) . '.' . self::r('a1', 9),
            'gitlab-runner-authentication-token' => 'glrt' . '-' . self::r('a1B', 20),
            'gitlab-scim-token' => 'glsoat' . '-' . self::r('a1B', 20),
            'gitlab-session-cookie' => '_gitlab' . '_session=' . self::r('a1', 32),
            'grafana-api-key' => 'eyJr' . 'IjoiL' . self::r('a1B', 80),
            'grafana-cloud-api-token' => 'gl' . 'c_' . self::r('a1B', 40),
            'grafana-service-account-token' => 'gl' . 'sa_' . self::r('a1B', 32) . '_' . self::r('0af9', 8),
            'harness-api-key' => 'pat.' . self::r('a1B', 22) . '.' . self::r('a1B', 24) . '.' . self::r('a1B', 20),
            'hashicorp-tf-api-token' => self::r('a1', 14) . '.atlas' . 'v1.' . self::r('a1', 65),
            'heroku-api-key-v2' => 'HRKU' . '-AA' . self::r('a1B', 58),
            'huggingface-access-token' => 'hf' . '_' . self::r('abcd', 34),
            'huggingface-organization-api-token' => 'api_org' . '_' . self::r('abcd', 34),
            'infracost-api-token' => 'ico' . '-' . self::r('a1B', 32),
            'intra42-client-secret' => 's-s4t2' . 'ud-' . self::r('0af9', 64),
            'linear-api-key' => 'lin_' . 'api_' . self::r('a1', 40),
            'maxmind-license-key' => self::r('a1B', 6) . '_' . self::r('a1B', 29) . '_mmk',
            'microsoft-teams-webhook' => 'https://acme.webhook.' . 'office.com/webhookb2/' . self::r('a1', 8) . '-' . self::r('a1', 4) . '-' . self::r('a1', 4) . '-' . self::r('a1', 4) . '-' . self::r('a1', 12) . '@' . self::r('a1', 8) . '-' . self::r('a1', 4) . '-' . self::r('a1', 4) . '-' . self::r('a1', 4) . '-' . self::r('a1', 12) . '/IncomingWebhook/' . self::r('a1', 32) . '/' . self::r('a1', 8) . '-' . self::r('a1', 4) . '-' . self::r('a1', 4) . '-' . self::r('a1', 4) . '-' . self::r('a1', 12),
            'notion-api-token' => 'nt' . 'n_' . self::r('1', 11) . self::r('a1B', 35),
            'npm-access-token' => 'np' . 'm_' . self::r('a1', 36),
            'octopus-deploy-api-key' => 'API' . '-' . self::r('A1', 26),
            'openai-api-key' => 'sk-' . self::r('a1B', 20) . 'T3Blbk' . 'FJ' . self::r('a1B', 20),
            'openshift-user-token' => 'sha256' . '~' . self::r('a1B', 43),
            'perplexity-api-key' => 'pplx' . '-' . self::r('a1B', 48),
            'planetscale-api-token' => 'pscale_' . 'tkn_' . self::r('a1', 40),
            'planetscale-oauth-token' => 'pscale_' . 'oauth_' . self::r('a1', 40),
            'planetscale-password' => 'pscale_' . 'pw_' . self::r('a1', 40),
            'postman-api-token' => 'PMA' . 'K-' . self::r('0af9', 24) . '-' . self::r('0af9', 34),
            'prefect-api-token' => 'pn' . 'u_' . self::r('a1B', 36),
            'private-key' => '-----BEGIN RSA PRIVATE' . ' KEY-----' . self::r('MIIE', 80) . '-----END RSA PRIVATE' . ' KEY-----',
            'pulumi-api-token' => 'pu' . 'l-' . self::r('0af9', 40),
            'pypi-upload-token' => 'pypi-' . 'AgEIcHlwaS5vcmc' . self::r('a1B', 60),
            'readme-api-token' => 'rdm' . 'e_' . self::r('a1', 70),
            'rubygems-api-token' => 'ruby' . 'gems_' . self::r('0af9', 48),
            'scalingo-api-token' => 'tk-' . 'us-' . self::r('a1B', 48),
            'sendgrid-api-token' => 'SG' . '.' . self::r('a1', 66),
            'sendinblue-api-token' => 'xkey' . 'sib-' . self::r('0af9', 64) . '-' . self::r('a1', 16),
            'sentry-org-token' => 'sntrys_' . 'eyJpYXQiO' . self::r('aB', 20) . 'LCJyZWdpb25fdXJs' . self::r('aB', 20) . '_' . self::r('aB', 43),
            'sentry-user-token' => 'snt' . 'ryu_' . self::r('0af9', 64),
            'settlemint-application-access-token' => 'sm_' . 'aat_' . self::r('a1B', 16),
            'settlemint-personal-access-token' => 'sm_' . 'pat_' . self::r('a1B', 16),
            'settlemint-service-access-token' => 'sm_' . 'sat_' . self::r('a1B', 16),
            'shippo-api-token' => 'shippo_' . 'live_' . self::r('0af9', 40),
            'shopify-access-token' => 'shpat' . '_' . self::r('0af9', 32),
            'shopify-custom-access-token' => 'shpca' . '_' . self::r('0af9', 32),
            'shopify-private-app-access-token' => 'shppa' . '_' . self::r('0af9', 32),
            'shopify-shared-secret' => 'shpss' . '_' . self::r('0af9', 32),
            'sidekiq-sensitive-url' => 'https://' . self::r('0af9', 8) . ':' . self::r('0af9', 8) . '@gems.contribsys.com/',
            'slack-app-token' => 'xa' . 'pp-1-A1B2-123456-' . self::r('a1', 20),
            'slack-bot-token' => 'xo' . 'xb-' . self::r('1', 11) . '-' . self::r('2', 11) . self::r('a1B', 20),
            'slack-config-access-token' => 'xo' . 'xe.xoxp-1-' . self::r('A1', 164),
            'slack-config-refresh-token' => 'xo' . 'xe-1-' . self::r('A1', 146),
            'slack-legacy-bot-token' => 'xo' . 'xb-' . self::r('1', 9) . '-' . self::r('a1B', 22),
            'slack-legacy-token' => 'xo' . 'xs-1-2-3-' . self::r('0af9', 20),
            'slack-legacy-workspace-token' => 'xo' . 'xa-2-' . self::r('a1B', 20),
            'slack-user-token' => 'xo' . 'xp-' . self::r('1', 11) . '-' . self::r('2', 11) . '-' . self::r('3', 11) . '-' . self::r('a1B', 30),
            'slack-webhook-url' => 'https://hooks.' . 'slack.com/services/' . self::r('a1B', 45),
            'stripe-access-token' => 'sk' . '_live_' . self::r('a1B', 24),
            'vault-batch-token' => 'hv' . 'b.' . self::r('a1B', 150),
        ];
    }

    public function testEveryCredentialRuleHasASampleThatIsRemoved(): void
    {
        $samples = self::samples();
        self::assertSame(array_keys(CredentialPatterns::RULES), array_keys($samples));

        foreach ($samples as $rule => $sample) {
            self::assertMatchesRegularExpression(CredentialPatterns::RULES[$rule], $sample, $rule);
            $redacted = (new LogRedactor())->redact("before {$sample} after");

            // No part of it either. A window the placeholder itself holds is not a leak.
            $windows = strlen($sample) - 9;
            for ($i = 0; $i < $windows; ++$i) {
                $window = substr($sample, $i, 10);
                if (!str_contains("[redacted: {$rule}]", $window)) {
                    self::assertStringNotContainsString($window, $redacted, $rule);
                }
            }
            self::assertStringStartsWith('before ', $redacted, $rule);
            self::assertStringContainsString('[redacted: ', $redacted, $rule);
            self::assertStringEndsWith(' after', $redacted, $rule);
        }
    }

    public function testOnlyTheSecretIsReplacedNotWhatFollowsIt(): void
    {
        $token = self::samples()['stripe-access-token'];

        self::assertSame("key '[redacted: stripe-access-token]'; done", (new LogRedactor())->redact("key '{$token}'; done"));
    }

    // In its own process: constants can't be undefined for the next test.
    #[RunInSeparateProcess]
    #[PreserveGlobalState(false)]
    public function testTheSitesOwnSecretsAreRemovedByValue(): void
    {
        define('DB_PASSWORD', 'Zq9/mysql "pass"');
        define('AUTH_KEY', 'short');
        define('NONCE_SALT', 'n0nce-salt-value-of-this-site');
        $redactor = new LogRedactor(['site-token' => 'lps_site_0123456789abcdef']);

        self::assertSame(
            'db [redacted: db-password] short [redacted: wp-config-salt] [redacted: site-token] end',
            $redactor->redact('db Zq9/mysql "pass" short n0nce-salt-value-of-this-site lps_site_0123456789abcdef end'),
        );
        self::assertSame('{"m":"is [redacted: db-password]"}', $redactor->redact((string) json_encode(['m' => 'is Zq9/mysql "pass"'])));
    }

    /** @return array<string, array{string, string}> */
    public static function lines(): array
    {
        $jwt = 'eyJ' . 'hbGciOiJIUzI1NiJ9.eyJ' . 'zdWIiOiIxMjM0In0.c2lnbmF0dXJl';
        $hash = '$P$' . 'B' . str_repeat('a1', 15);

        return [
            'authorization header' => ['Authorization: Basic dXNlcjpodW50ZXIy sent', 'Authorization: Basic [redacted: authorization] sent'],
            'authorization in print_r' => ['[Authorization] => Bearer abc123def456 ok', '[Authorization] => Bearer [redacted: authorization] ok'],
            'bearer alone' => ['with Bearer abcdef0123456789xyz now', 'with Bearer [redacted: authorization] now'],
            'unknown authorization scheme' => ['Authorization: Custom opaque-credential', 'Authorization: [redacted: authorization]'],
            'unknown scheme, quoted' => ["['Authorization' => 'Negotiate YIIabc123'] sent", "['Authorization' => '[redacted: authorization]'] sent"],
            'ipv4 mapped in ipv6' => ['client ::ffff:203.0.113.7 end', 'client [redacted: ip-address] end'],
            'made by inside a value' => [
                "WordPress database error Oops for query INSERT INTO t VALUES ('hello made by writer', 'hunter2') made by f",
                'WordPress database error Oops for query INSERT INTO t VALUES (?, ?) made by f',
            ],
            'made by inside a value over lines' => [
                "WordPress database error Oops for query INSERT INTO t VALUES ('hello made by writer',\n'hunter2') made by f",
                "WordPress database error Oops for query INSERT INTO t VALUES (?,\n?) made by f",
            ],
            'jwt' => ["got {$jwt} back", 'got [redacted: jwt] back'],
            'url credentials' => ['GET https://jane:hunter2@example.test/a failed', 'GET https://[redacted: url-credentials]@example.test/a failed'],
            'password hash' => ["hash {$hash} stored", 'hash [redacted: password-hash] stored'],
            'query string' => ['GET /x?user=1&password=hunter2&b=2', 'GET /x?user=1&password=[redacted: secret-value]&b=2'],
            'reset key' => ['/wp-login.php?action=rp&key=Ab12Cd34&x=1', '/wp-login.php?action=rp&key=[redacted: secret-value]&x=1'],
            'json' => ['body {"client_secret": "a b\"c", "n": 1}', 'body {"client_secret": "[redacted: secret-value]", "n": 1}'],
            'name=value' => ['smtp_pass=hunter2 api_key: Xy12 nonce=ab12cd', 'smtp_pass=[redacted: secret-value] api_key: [redacted: secret-value] nonce=[redacted: secret-value]'],
            'print_r' => ['[user_pass] => hunter2', '[user_pass] => [redacted: secret-value]'],
            'stack trace' => [
                "[25-Dec-2026 10:00:00 UTC] #0 /var/www/wp-content/plugins/a/b.php(12): wp_signon('jane', 'hunter2')",
                "[25-Dec-2026 10:00:00 UTC] #0 /var/www/wp-content/plugins/a/b.php(12): wp_signon('[redacted: argument]')",
            ],
            'stack trace of a method' => ["#3 [internal function]: A\\B->check(Object(C), 'it's secret', 5)", "#3 [internal function]: A\\B->check(Object(C), '[redacted: argument]', 5)"],
            'database error' => [
                "WordPress database error Duplicate entry 'jane' for key 'login' for query INSERT INTO `wp_users` VALUES ('jane', 42) made by wp_insert_user",
                "WordPress database error Duplicate entry '?' for key 'login' for query INSERT INTO `wp_users` VALUES (?, ?) made by wp_insert_user",
            ],
            'database error over lines' => [
                "WordPress database error Oops for query SELECT *\nFROM t\nWHERE a = 'jane' made by f\nnext",
                "WordPress database error Oops for query SELECT *\nFROM t\nWHERE a = ? made by f\nnext",
            ],
            'email' => ['mail to jane.doe+x@example.co.uk failed', 'mail to [redacted: email] failed'],
            'email in a url' => ['/?e=jane%40example.test&a=1', '/?e=[redacted: email]&a=1'],
            'ipv4' => ['client 203.0.113.7:443 refused', 'client [redacted: ip-address]:443 refused'],
            'ipv6' => ['client 2001:db8::8a2e:370:7334 and ::1 refused', 'client [redacted: ip-address] and [redacted: ip-address] refused'],
        ];
    }

    #[DataProvider('lines')]
    public function testEachKindIsReplacedAndTheRestOfTheLineKept(string $line, string $expected): void
    {
        self::assertSame($expected, (new LogRedactor())->redact($line));
    }

    public function testWhatIsNotASecretIsKept(): void
    {
        $text = implode("\n", [
            '[25-Dec-2026 12:30:45 UTC] PHP Fatal error: Uncaught TypeError in /var/www/html/wp-includes/class-wp-token.php:42',
            '#1 /var/www/wp-content/plugins/acme/src/PasswordReset.php(7): Acme\PasswordReset::send(Object(WP_User))',
            'WordPress 6.7.1, PHP 8.3.14, commit 3f2a9c1d8e7b6a5f4c3d2e1f0a9b8c7d6e5f4a3b, on 2026-12-25',
            'Mozilla/5.0 Chrome/120.0.0.0 image@2x.png WP_Token::create() at 10:20:30',
            'syntax error, unexpected token "}", password= and token=null',
        ]);

        self::assertSame($text, (new LogRedactor())->redact($text));
    }

    public function testAPrivateKeyOverSeveralLinesIsRemoved(): void
    {
        $begin = '-----BEGIN RSA PRIVATE' . ' KEY-----';
        $end = '-----END RSA PRIVATE' . ' KEY-----';

        self::assertSame(
            "key: [redacted: private-key]\nnext",
            (new LogRedactor())->redact("key: {$begin}\nMIIEowIBAAKCAQEA\nq1w2e3r4\n{$end}\nnext"),
        );
        // Cut at the start of the window.
        self::assertSame("[redacted: private-key]\nnext", (new LogRedactor())->redact("MIIEowIBAAKCAQEA\nq1w2e3r4\n{$end}\nnext"));
        // Never ended: the next entry is kept.
        self::assertSame(
            "[redacted: private-key]\n[25-Dec-2026 10:00:00 UTC] next",
            (new LogRedactor())->redact("{$begin}\nMIIEowIBAAKCAQEA\n[25-Dec-2026 10:00:00 UTC] next"),
        );
    }

    public function testAKeyWrittenOneEntryPerLineIsRemoved(): void
    {
        $at = '[25-Dec-2026 10:00:00 UTC] ';
        $text = $at . '-----BEGIN RSA PRIVATE' . " KEY-----\n" . $at . self::r('MIIE', 64) . "\n" . $at . '-----END RSA PRIVATE' . " KEY-----\n" . $at . 'next';

        self::assertSame($at . "[redacted: private-key]\n" . $at . 'next', (new LogRedactor())->redact($text));
    }

    public function testLinesBeforeTheEndOfACutKeyAreKept(): void
    {
        $text = '[25-Dec-2026 10:00:00 UTC] before' . "\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE" . ' KEY-----';

        self::assertSame("[25-Dec-2026 10:00:00 UTC] before\n[redacted: private-key]", (new LogRedactor())->redact($text));
    }

    public function testASecretOverTwoLinesKeepsEachJsonLineInPlace(): void
    {
        $redactor = new LogRedactor(['site-token' => "abcd\nefgh"]);

        self::assertSame(
            "[redacted: site-token]\n\n{\"route\":\"/a\",\"t\":\"password=[redacted: secret-value]\"}\n{\"route\":\"/b\"}",
            $redactor->redact("abcd\nefgh\n{\"route\":\"/a\",\"t\":\"password=hunter2\"}\n{\"route\":\"/b\"}"),
        );
    }

    public function testASecretOverTwoJsonLinesIsNotBroughtBack(): void
    {
        $removed = '[line removed: could not be checked]';

        self::assertSame(
            "{\"c\":1}\n{$removed}\n{$removed}\n{\"d\":3}",
            (new LogRedactor(['site-token' => "9}\n{\"b\":2"]))->redact("{\"c\":1}\n{\"a\":9}\n{\"b\":2}\n{\"d\":3}"),
        );
        // Not even its first half, when the next line is not JSON.
        self::assertSame(
            "{$removed}\n end",
            (new LogRedactor(['site-token' => "123}\nefgh"]))->redact("{\"a\":123}\nefgh end"),
        );
    }

    // Written without escaped slashes, a quoted secret has a form only decoding finds.
    public function testAJsonValueIsCheckedEvenWhenTheTextPassFindsNothing(): void
    {
        $redactor = new LogRedactor(['site-token' => 'Zq9/a "b" secret']);
        $line = (string) json_encode(['message' => 'Zq9/a "b" secret'], JSON_UNESCAPED_SLASHES);

        self::assertSame('{"message":"[redacted: site-token]"}', $redactor->redact($line));
        self::assertSame('{ "a": 1 }', $redactor->redact('{ "a": 1 }'));
    }

    public function testNumbersAndAuthorizationUnderASecretNameAreRemovedFromJson(): void
    {
        self::assertSame(
            '{"password":"[redacted: secret-value]","secret":["[redacted: secret-value]"],"Authorization":"[redacted: authorization]","ms":12}',
            (new LogRedactor())->redact('{"password":12345678,"secret":[42],"Authorization":"Custom opaque","ms":12}'),
        );
    }

    public function testAProfileLineStillParses(): void
    {
        $line = (string) json_encode([
            'route' => '/a?token=abc123',
            'ms' => 500.0,
            'token' => 'abc"def',
            'errors' => ['mail jane@example.test', 'x' => 'password="hunter2"'],
            'empty' => new \stdClass(),
        ], JSON_PRESERVE_ZERO_FRACTION);

        $redacted = (new LogRedactor())->redact($line);

        self::assertNotNull(json_decode($redacted));
        foreach (['abc123', 'abc\"def', 'jane@', 'hunter2'] as $secret) {
            self::assertStringNotContainsString($secret, $redacted);
        }
        self::assertStringContainsString('"ms":500.0', $redacted);
        self::assertStringContainsString('"empty":{}', $redacted);
    }

    public function testAQueryWithoutACallerIsMaskedToItsEnd(): void
    {
        self::assertSame(
            'WordPress database error Oops for query INSERT INTO t VALUES (?, ?)',
            (new LogRedactor())->redact("WordPress database error Oops for query INSERT INTO t VALUES ('hello made by writer', 'hunter2')"),
        );
        self::assertSame(
            "WordPress database error Oops for query SELECT ? made by require('wp-load.php'), WP->main, Acme\\Loader::{closure}",
            (new LogRedactor())->redact("WordPress database error Oops for query SELECT 'jane' made by require('wp-load.php'), WP->main, Acme\\Loader::{closure}"),
        );
    }

    /** @return array<string, array{string, string}> */
    public static function callers(): array
    {
        return [
            'cut value' => ["SELECT 'hello made by swordfish", 'SELECT ?'],
            'cut value, double quotes' => ['SELECT "hello made by swordfish', 'SELECT ?'],
            'cut value after an escaped quote' => ["SELECT 'it\\'s made by swordfish", 'SELECT ?'],
            'cut comment' => ['SELECT 1 /* hello made by swordfish', 'SELECT ? ?'],
            'closed value with an escaped quote' => ["SELECT 'it\\'s' made by f", 'SELECT ? made by f'],
            'closed value with a doubled quote' => ["SELECT 'it''s' made by f", 'SELECT ? made by f'],
            'quote in a name and a comment' => ["SELECT `it's` /* it's */ FROM t made by f", "SELECT `it's` ? FROM t made by f"],
        ];
    }

    #[DataProvider('callers')]
    public function testACallerIsOnlyReadOutsideOfAValue(string $query, string $expected): void
    {
        $before = 'WordPress database error Oops for query ';

        self::assertSame($before . $expected, (new LogRedactor())->redact($before . $query));
    }

    public function testAJsonLineAfterWhitespaceStillParses(): void
    {
        self::assertSame('{"password":"[redacted: secret-value]"}', (new LogRedactor())->redact(' {"password":12345678}'));
    }

    public function testTheSitesOwnSecretsAreRemovedFromJsonNumbers(): void
    {
        self::assertSame(
            '{"n":"[redacted: db-password]","f":"9[redacted: db-password].5","ms":12,"d":1.5}',
            (new LogRedactor(['db-password' => '12345678']))->redact('{"n":12345678,"f":912345678.5,"ms":12,"d":1.5}'),
        );
    }

    #[RunInSeparateProcess]
    public function testAJsonLineAPatternFailsOnIsNotRebuilt(): void
    {
        ini_set('pcre.jit', '0');
        ini_set('pcre.backtrack_limit', '1');

        self::assertStringNotContainsString('12345678', (new LogRedactor())->redact('{"password":12345678}'));
    }

    // In its own process: the limit must not reach the other tests.
    #[RunInSeparateProcess]
    public function testALineAPatternFailsOnIsRemovedNeverReturned(): void
    {
        ini_set('pcre.jit', '0');
        ini_set('pcre.backtrack_limit', '1');

        $redacted = (new LogRedactor())->redact('password=hunter2 jane@example.test');

        self::assertStringNotContainsString('hunter2', $redacted);
        self::assertStringNotContainsString('jane@', $redacted);
        self::assertStringContainsString('[line removed: could not be checked]', $redacted);
    }

    public function test512KilobytesAreRedactedQuickly(): void
    {
        $block = implode("\n", [
            '[25-Dec-2026 10:00:00 UTC] PHP Warning:  Undefined array key "title" in /var/www/html/wp-content/plugins/acme/src/Catalog.php on line 42',
            '[25-Dec-2026 10:00:01 UTC] PHP Stack trace:',
            "[25-Dec-2026 10:00:01 UTC] #0 /var/www/html/wp-includes/class-wp-hook.php(324): acme_render('a', 'b')",
            '[25-Dec-2026 10:00:02 UTC] Sync of 44 posts from 203.0.113.7 done for jane@example.test',
            '',
        ]);
        $text = str_repeat($block, intdiv(512 * 1024, strlen($block)));

        $start = microtime(true);
        (new LogRedactor())->redact($text);
        $ms = (microtime(true) - $start) * 1000.0;
        fwrite(STDERR, sprintf("\nLogRedactor: %d KB in %.0f ms\n", strlen($text) / 1024, $ms));

        // Far above the 200 ms aimed at: a slow or busy CI machine must not fail it.
        self::assertLessThan(2000.0, $ms);
    }
}
