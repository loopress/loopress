import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js'
import {z} from 'zod'

// Text inputs become arguments of the `lps` command line, where a leading "-" makes one a flag:
// `path: "--yes"` would confirm a prompt instead of naming a directory. Only a searched text can
// legitimately start with one, and its tool passes it as `--grep=<value>` or `--endpoint=<value>`,
// which stays a value.
const FREE_TEXT = new Set(['endpoint', 'grep'])
function readAsFlag(value: unknown): boolean {
  return Array.isArray(value) ? value.some(readAsFlag) : typeof value === 'string' && value.startsWith('-')
}

export function strictInput(shape: z.ZodRawShape): z.ZodObject {
  // Strict: an input the tool does not have (`environment` instead of `env`) would otherwise be
  // dropped silently, and the call would go to the default environment.
  return z.strictObject(shape).superRefine((input, context) => {
    for (const [name, value] of Object.entries(input)) {
      if (!FREE_TEXT.has(name) && readAsFlag(value)) context.addIssue({code: 'custom', message: 'must not start with "-"', path: [name]})
    }
  })
}

// Applies strictInput to every tool registered on `server` after this call, so a new tool cannot
// forget it.
export function useStrictInputs(server: McpServer): void {
  const register = server.registerTool.bind(server) as (name: string, config: object, handler: unknown) => ReturnType<McpServer['registerTool']>
  server.registerTool = ((name: string, config: {inputSchema?: z.ZodRawShape}, handler: unknown) =>
    register(name, {...config, inputSchema: strictInput(config.inputSchema ?? {})}, handler)) as McpServer['registerTool']
}
