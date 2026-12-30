<?php

declare(strict_types=1);

namespace Loopress\Pages;

// The child theme's files changed on the server between the read a push was planned from and its write.
final class ChildThemeChangedException extends \RuntimeException {}
