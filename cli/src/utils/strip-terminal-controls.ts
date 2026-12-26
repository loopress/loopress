import {stripVTControlCharacters} from 'node:util'

// C0 (but tab), DEL, C1, and the marks that reorder text on screen.
// eslint-disable-next-line no-control-regex -- matching them is the point
const CONTROLS = /[\u{0}-\u{8}\u{A}-\u{1F}\u{7F}-\u{9F}\u{61C}\u{200E}\u{200F}\u{202A}-\u{202E}\u{2066}-\u{2069}]/gu

// For text written by a site's visitors (URLs, user agents in a log): nothing in it may drive the
// terminal it is printed in.
export function stripTerminalControls(text: string): string {
  return stripVTControlCharacters(text).replaceAll(CONTROLS, '')
}
