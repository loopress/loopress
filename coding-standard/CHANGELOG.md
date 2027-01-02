# @loopress/coding-standard

## 2027.0.1

No changes in this release.

## 2027.0.0

### Minor Changes

- e8fb0f5: First release on Packagist: the PHPStan and PHPCS preset for the PHP of a Loopress project. It has the same version number as the Loopress plugin, and requires PHP 8.3 like it.
- f247dad: New `ruleset-security.xml`: the security checks of the preset alone, with no remark on layout or naming. PHPStan now runs at level 8, which reports a post used without checking it exists, without the two checks that flag correct code. Both PHPCS rulesets read PHP files only, no longer a block's `view.js`.
