import {LpsError, LpsResult} from './run-lps.js'

// A read-only or pull tool's payload: the CLI's own JSON on success, or its error envelope on
// failure, with its warnings. A list that came with warnings is wrapped, `{result, warnings}`.
export function unwrap<T>(result: LpsResult<T>): {error: LpsError} | T {
  const payload = result.ok ? result.data : {error: result.error}
  return result.warnings ? (withWarnings(payload, result.warnings) as T) : payload
}

function withWarnings(payload: unknown, warnings: string[]): object {
  return {...(Array.isArray(payload) ? {result: payload} : (payload as object)), warnings}
}

export function toCallToolResult(payload: unknown): {content: Array<{text: string; type: 'text'}>; isError: boolean} {
  const isError = Boolean(payload && typeof payload === 'object' && 'error' in payload)
  return {content: [{text: JSON.stringify(payload, null, 2), type: 'text'}], isError}
}
