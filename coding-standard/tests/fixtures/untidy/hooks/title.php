<?php

declare(strict_types=1);

use Loopress\Hooks\Attribute\Filter;

// Correct and safe, but not laid out as WordPress asks: only ruleset.xml may complain.
class Title
{
    #[Filter('the_title')]
    public function shorten(string $title): string
    {
        $length=strlen($title);
        if ($length == 0) { return $title; }
        return substr($title,0,60);
    }
}
