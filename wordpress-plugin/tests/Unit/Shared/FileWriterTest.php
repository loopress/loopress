<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Shared;

use Loopress\Shared\FileWriter;
use PHPUnit\Framework\TestCase;

class FileWriterTest extends TestCase
{
    // ── withGuard ────────────────────────────────────────────────────────────

    public function test_withGuard_inserts_the_guard_right_after_declare(): void
    {
        $code = "<?php\n\ndeclare(strict_types=1);\n\nfinal class Hello\n{\n}\n";

        $result = FileWriter::withGuard($code);

        $this->assertStringContainsString(
            "declare(strict_types=1);\nif (!defined('ABSPATH')) {\n    exit;\n}\n\n\nfinal class Hello",
            $result,
        );
    }

    public function test_withGuard_tolerates_whitespace_variations_around_declare(): void
    {
        $code = "<?php\ndeclare ( strict_types = 1 ) ;\nfinal class Hello {}\n";

        $result = FileWriter::withGuard($code);

        $this->assertStringContainsString('ABSPATH', $result);
    }

    public function test_withGuard_rejects_a_file_without_declare_strict_types(): void
    {
        $this->expectException(\InvalidArgumentException::class);

        FileWriter::withGuard("<?php\nfinal class Hello {}\n");
    }

    public function test_withGuard_rejects_a_file_with_declare_appearing_twice(): void
    {
        $code = "<?php\ndeclare(strict_types=1);\n// declare(strict_types=1); again in a comment\nfinal class Hello {}\n";

        $this->expectException(\InvalidArgumentException::class);

        FileWriter::withGuard($code);
    }

    // Regression: a semicolon-form namespace declaration must stay the very first statement
    // after declare(), or PHP fatals ("namespace declaration statement has to be the very
    // first statement in the script"). Inserting the guard between the two, as a naive
    // "right after declare()" rule would, produced exactly that.
    public function test_withGuard_inserts_the_guard_after_a_semicolon_form_namespace_declaration(): void
    {
        $code = "<?php\n\ndeclare(strict_types=1);\n\nnamespace Acme\\Hooks;\n\nfinal class Hello\n{\n}\n";

        $result = FileWriter::withGuard($code);

        $this->assertStringContainsString(
            "namespace Acme\\Hooks;\nif (!defined('ABSPATH')) {\n    exit;\n}\n",
            $result,
        );
        $this->assertStringNotContainsString("declare(strict_types=1);\nif (!defined('ABSPATH'))", $result);
    }

    public function test_withGuard_tolerates_a_comment_between_declare_and_namespace(): void
    {
        $code = "<?php\ndeclare(strict_types=1);\n// a comment\nnamespace Acme\\Hooks;\nfinal class Hello {}\n";

        $result = FileWriter::withGuard($code);

        $this->assertStringContainsString("namespace Acme\\Hooks;\nif (!defined('ABSPATH'))", $result);
    }

    // ── stripGuard ───────────────────────────────────────────────────────────

    public function test_stripGuard_is_the_exact_inverse_of_withGuard(): void
    {
        $original = "<?php\n\ndeclare(strict_types=1);\n\nfinal class Hello\n{\n    public function get(): array\n    {\n        return ['hello' => 'world'];\n    }\n}\n";

        $roundTripped = FileWriter::stripGuard(FileWriter::withGuard($original));

        $this->assertSame($original, $roundTripped);
    }

    public function test_stripGuard_keeps_the_guard_text_the_file_itself_holds(): void
    {
        $original = "<?php\n\ndeclare(strict_types=1);\n\nclass GuardText\n{\n    public const T = <<<'X'\nabc\nif (!defined('ABSPATH')) {\n    exit;\n}\nX;\n}\n";

        $this->assertSame($original, FileWriter::stripGuard(FileWriter::withGuard($original)));
    }

    public function test_stripGuard_removes_the_guard_after_a_namespace_declaration(): void
    {
        $original = "<?php\n\ndeclare(strict_types=1);\n\nnamespace Acme\\Hooks;\n\nfinal class Hello\n{\n}\n";

        $this->assertSame($original, FileWriter::stripGuard(FileWriter::withGuard($original)));
    }

    public function test_stripGuard_is_a_no_op_on_content_without_a_guard(): void
    {
        $code = "<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n";

        $this->assertSame($code, FileWriter::stripGuard($code));
    }

    // ── repoLine ─────────────────────────────────────────────────────────────

    /** @return iterable<string, array{string}> */
    public static function guardedSources(): iterable
    {
        yield 'declare only' => ["<?php\n// A\ndeclare(strict_types=1);\n\nfinal class Hello\n{\n}\n"];
        yield 'a namespace' => ["<?php\ndeclare(strict_types=1);\n\nnamespace Acme;\n\nfinal class Hello\n{\n}\n"];
        yield 'Windows line endings' => ["<?php\r\ndeclare(strict_types=1);\r\n\r\nfinal class Hello\r\n{\r\n}\r\n"];
    }

    #[\PHPUnit\Framework\Attributes\DataProvider('guardedSources')]
    public function test_repoLine_finds_every_line_of_the_repo_back_from_the_deployed_file(string $code): void
    {
        $guarded  = FileWriter::withGuard($code);
        $deployed = array_map('trim', explode("\n", $guarded));

        foreach (array_map('trim', explode("\n", $code)) as $index => $text) {
            if ($text === '' || $text === '}') {
                continue;
            }
            $line = (int) array_search($text, $deployed, true) + 1;
            $this->assertSame($index + 1, FileWriter::repoLine($guarded, $line), $text);
            // Deployed through git or rsync: no guard, nothing to take off.
            $this->assertSame($index + 1, FileWriter::repoLine($code, $index + 1));
        }
    }
}
