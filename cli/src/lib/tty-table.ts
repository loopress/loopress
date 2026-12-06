import ttyTableModule from 'tty-table'

// tty-table 7 ships CJS-flavored typings (`types` before `import` in its exports map), so under
// Node16 resolution TS types the default import as the whole CJS namespace, while at runtime the
// ESM build's default export is the factory itself (it exports no named `Table`). Its own file so
// the lint exception in eslint.config.mjs covers nothing else.
export const ttyTable = ttyTableModule as unknown as typeof ttyTableModule.default
