<?php

declare(strict_types=1);

namespace Loopress\PHPStan;

use PhpParser\Node;
use PhpParser\Node\Expr\New_;
use PhpParser\Node\Expr\Throw_;
use PhpParser\Node\Name;
use PHPStan\Analyser\Scope;
use PHPStan\Rules\Rule;
use PHPStan\Rules\RuleErrorBuilder;

/**
 * Sonar's php:S112: throw a dedicated exception (see each module's Exception/ folder), never a
 * bare \Exception, \RuntimeException or \ErrorException.
 *
 * @implements Rule<Throw_>
 */
final class NoGenericExceptionRule implements Rule
{
    private const GENERIC = ['exception', 'runtimeexception', 'errorexception'];

    public function getNodeType(): string
    {
        return Throw_::class;
    }

    public function processNode(Node $node, Scope $scope): array
    {
        if (!$node->expr instanceof New_ || !$node->expr->class instanceof Name) {
            return [];
        }

        $class = $scope->resolveName($node->expr->class);
        if (!in_array(strtolower($class), self::GENERIC, true)) {
            return [];
        }

        return [
            RuleErrorBuilder::message("Throw a dedicated exception instead of \\{$class} (Sonar php:S112).")
                ->identifier('loopress.genericException')
                ->build(),
        ];
    }
}
