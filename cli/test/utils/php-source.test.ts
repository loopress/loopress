import {describe, expect, it} from 'vitest'

import {HOOK_FILES_RESOURCE, phpFileProblems} from '../../src/resources/php-files/spec.js'
import {parsePhp, phpTokens, unreadablePhpWarnings} from '../../src/utils/php-source.js'

// Valid PHP the tokenizer does not know: a `#` comment inside an attribute.
const unreadable = "<?php\ndeclare(strict_types=1);\nclass A {\n#[Other('a'), # why\nMore]\npublic function a() {}\n}\n"

describe('a PHP file the parser cannot read', () => {
  it('is a warning, never a problem that would stop a push', () => {
    expect(phpTokens(unreadable)).toBeUndefined()
    expect(phpFileProblems(HOOK_FILES_RESOURCE, 'a', unreadable)).toEqual([])
    expect(unreadablePhpWarnings('a', unreadable)).toEqual([expect.stringMatching(/^a\.php could not be checked locally \(.+ line 4.*\): the site checks it on push\.$/u)])
  })

  // The lexer never returned on these.
  it.each(['<?php\n#[ ', "<?php\n#[Action('init')\n", '<?php\nclass A {\n#[Other(\n\t'])('stops on an attribute left open at the end: %j', (source) => {
    expect(phpTokens(source)).toBeUndefined()
    expect(unreadablePhpWarnings('a', source)).toEqual(['a.php could not be checked locally (an attribute is not closed): the site checks it on push.'])
    expect(() => parsePhp(source)).toThrow('cannot be read as PHP (')
  })

  it('throws when its statements are asked for', () => {
    expect(() => parsePhp(unreadable)).toThrow('cannot be read as PHP (')
  })
})

describe('a PHP file the parser can read', () => {
  it('gives its tokens without comments and whitespace, and no warning', () => {
    const source = '<?php\n// note\nfoo( 1 ); /* end */'

    expect(phpTokens(source)?.map((token) => token.text.trim())).toEqual(['<?php', 'foo', '(', '1', ')', ';'])
    expect(unreadablePhpWarnings('a', source)).toEqual([])
  })
})
