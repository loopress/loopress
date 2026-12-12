// A composer.lock body, as `loopress/v1/composer/lock` returns it, that manages these wpackagist
// plugins or themes.
export function lockManaging(type: 'plugin' | 'theme', ...slugs: string[]): string {
  return JSON.stringify({packages: slugs.map((slug) => ({name: `wpackagist-${type}/${slug}`}))})
}
