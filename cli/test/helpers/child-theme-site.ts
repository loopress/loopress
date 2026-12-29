import {Buffer} from 'node:buffer'
import {isDeepStrictEqual} from 'node:util'

import {type ChildTheme, type OutsideChange, type Part, type Template} from '../../src/resources/child-theme/format.js'
import {sha256} from './sha256.js'

type Body = {
  assets: Array<{content: string; path: string}>
  blocks: Array<{css: string; name: string}>
  expectedFiles?: Record<string, string>
  parts: Part[]
  restoredFiles?: Array<{content: string; path: string}>
  style: string
  templates: Template[]
}

const HEADER = '/* Generated */\n'

// A site with the files of its child theme, answering like ChildThemeController: it records what it
// writes, and reports what differs since. `beforePut` runs between the push's read and its write.
export class ChildThemeSite {
  beforePut: () => void = () => {/* nothing moves */}
  client = {
    get: async (path: string) => (path.endsWith('/files') ? {files: this.changedFiles()} : this.describe()),
    post: async () => ({}),
    put: async (_path: string, body: Body) => {
      this.beforePut()
      this.puts.push(body)
      const now = this.hashes()
      if (body.expectedFiles && !isDeepStrictEqual(body.expectedFiles, now)) {
        throw new Error('Files changed on the server while this push ran', {cause: {response: {body: '{}', statusCode: 409}}})
      }

      this.files = {
        'style.css': HEADER + body.style,
        'theme.json': '{}',
        ...Object.fromEntries([
          ...body.templates.map(({html, slug}) => [`templates/${slug}.html`, html]),
          ...body.parts.map(({html, slug}) => [`parts/${slug}.html`, html]),
          ...body.blocks.map(({css, name}) => [`blocks/${name}.css`, css]),
        ]),
      }
      this.recorded = this.hashes()
      this.legacy = undefined
      for (const {content, path} of body.restoredFiles ?? []) {
        this.files[path] = Buffer.from(content, 'base64').toString()
        if (Object.hasOwn(this.recorded, path)) this.recorded[path] = ''
      }

      return this.describe()
    },
  }

  files: Record<string, string> = {}
  legacy: 'no-record' | 'old-plugin' | undefined
  maxFileBytes: number | undefined
  maxTotalBytes: number | undefined
  puts: Body[] = []
  recorded: Record<string, string> = {}

  unreadable = new Set<string>()

  private changedFiles(): Array<{content: string; path: string}> {
    return this.outsideChanges()
      .filter(({path, status}) => status !== 'deleted' && !this.unreadable.has(path))
      .map(({path}) => ({content: Buffer.from(this.files[path] ?? '').toString('base64'), path}))
  }

  private describe(): ChildTheme {
    const under = (dir: string) => Object.entries(this.files).filter(([path]) => path.startsWith(`${dir}/`))
    const html = (dir: string) => under(dir).filter(([path]) => path.endsWith('.html')).map(([path, content]) => ({html: content, slug: path.slice(dir.length + 1, -'.html'.length)}))
    const style = (this.files['style.css'] ?? '').replace(HEADER, '')
    return {
      active: true,
      assets: {},
      css: Object.fromEntries([...(style === '' ? [] : [['style.css', sha256(style)]]), ...under('blocks').map(([path, content]) => [path, sha256(content)])]) as Record<string, string>,
      customized: [],
      exists: Object.keys(this.files).length > 0,
      generatedCurrent: this.files['theme.json'] === '{}' && (this.files['style.css'] ?? '').startsWith(HEADER),
      ...(this.maxFileBytes !== undefined && {maxFileBytes: this.maxFileBytes}),
      ...(this.maxTotalBytes !== undefined && {maxTotalBytes: this.maxTotalBytes}),
      parent: 'bakery',
      parts: html('parts').map((part) => ({...part, area: 'uncategorized', title: part.slug})),
      stylesheet: 'bakery-loopress',
      templates: html('templates'),
      ...(this.legacy !== 'old-plugin' && {files: this.hashes(), outsideChanges: this.outsideChanges(), recorded: this.legacy === undefined}),
    }
  }

  // An unreadable file is reported with a marker in place of its hash.
  private hashes(): Record<string, string> {
    return Object.fromEntries(Object.entries(this.files).toSorted(([a], [b]) => a.localeCompare(b)).map(([path, content]) => [path, this.unreadable.has(path) ? 'unreadable' : sha256(content)]))
  }

  private outsideChanges(): OutsideChange[] {
    const now = this.hashes()
    if (this.legacy === 'no-record') return Object.keys(now).filter((path) => path.endsWith('.php')).map((path) => ({path, status: 'added'}))
    return [
      ...Object.entries(now).flatMap(([path, hash]): OutsideChange[] => {
        const pushed = this.recorded[path]
        if (pushed === undefined) return [{path, status: 'added'}]
        return pushed === hash ? [] : [{path, pushed, status: 'edited'}]
      }),
      ...Object.entries(this.recorded).filter(([path]) => !Object.hasOwn(now, path)).map(([path, pushed]): OutsideChange => ({path, pushed, status: 'deleted'})),
    ]
  }
}
