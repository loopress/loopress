<?php

declare(strict_types=1);

namespace Loopress\Form\Exception;

// Thrown when a pushed form holds active content (<script>, <style>, on*= handlers) that the
// sanitizer would strip, and the request did not accept it (`"allowStripping": true`, the CLI's
// --overwrite): stripping is never done silently, a round trip of an untouched form would
// otherwise lose it with no warning. Maps to HTTP 422.
final class FormActiveContentException extends \RuntimeException {}
