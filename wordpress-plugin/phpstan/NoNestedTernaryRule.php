<?php

declare(strict_types=1);

namespace Loopress\PHPStan;

use PhpParser\Node;
use PhpParser\Node\Expr\Ternary;
use PhpParser\NodeFinder;
use PHPStan\Analyser\Scope;
use PHPStan\Rules\Rule;
use PHPStan\Rules\RuleErrorBuilder;

/**
 * Sonar's php:S3358: no ternary inside another one, even through a closure. Extract the inner
 * one into its own statement.
 *
 * @implements Rule<Ternary>
 */
final class NoNestedTernaryRule implements Rule
{
    public function getNodeType(): string
    {
        return Ternary::class;
    }

    public function processNode(Node $node, Scope $scope): array
    {
        $branches = array_filter([$node->cond, $node->if, $node->else]);
        if ((new NodeFinder())->findFirstInstanceOf($branches, Ternary::class) === null) {
            return [];
        }

        return [
            RuleErrorBuilder::message('Extract the nested ternary into its own statement (Sonar php:S3358).')
                ->identifier('loopress.nestedTernary')
                ->build(),
        ];
    }
}
