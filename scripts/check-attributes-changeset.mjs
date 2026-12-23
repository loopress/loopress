// Fails when the branch changes the attribute classes and adds no changeset for the Composer
// package that ships them. Usage: node scripts/check-attributes-changeset.mjs
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'

const changed = (filter, ...paths) =>
  execFileSync('git', ['diff', '--name-only', `--diff-filter=${filter}`, 'origin/main...HEAD', '--', ...paths], {encoding: 'utf8'}) // NOSONAR: CI script, git from PATH like every other build tool
    .split('\n')
    .filter(Boolean)

const classes = changed('ACDMRT', 'wordpress-plugin/src/*/Attribute/*')
const described = changed('AMR', '.changeset/*.md').some((file) =>
  /^["']@loopress\/php-attributes["']:/m.test(readFileSync(file, 'utf8')),
)

if (classes.length > 0 && !described) {
  console.error(
    `These classes ship in loopress/php-attributes, add a changeset for "@loopress/php-attributes":\n${classes.join('\n')}`,
  )
  process.exit(1)
}
