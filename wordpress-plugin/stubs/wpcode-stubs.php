<?php

// Signatures for WPCode (https://wordpress.org/plugins/insert-headers-and-footers/), purely for
// static analysis. WPCode isn't a Composer dependency of this plugin (it's an optional runtime
// dependency, see WPCodeSnippetProvider::isActive()), so neither PHPStan nor Psalm can otherwise
// see it. Only the members WPCodeSnippetProvider uses, not the real classes' full shape.

class WPCode_Snippet_Cache
{
    public function cache_all_loaded_snippets(): void
    {
    }
}

class WPCode
{
    public WPCode_Snippet_Cache $cache;
}

function wpcode(): WPCode
{
}
