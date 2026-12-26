#!/usr/bin/env node
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js'
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js'
import {createRequire} from 'node:module'

import {registerProjectResources} from './resources/project.js'
import {registerAcfTools} from './tools/acf.js'
import {registerRouteTools} from './tools/route.js'
import {registerAppTools} from './tools/app.js'
import {registerBulkTools} from './tools/bulk.js'
import {registerComposerTools} from './tools/composer.js'
import {registerContentTools} from './tools/content.js'
import {registerCptTools} from './tools/cpt.js'
import {registerDiffTools} from './tools/diff.js'
import {registerDoctorTools} from './tools/doctor.js'
import {registerSmokeTools} from './tools/smoke.js'
import {registerFormTools} from './tools/form.js'
import {registerBlockTools} from './tools/block.js'
import {registerHookTools} from './tools/hooks.js'
import {registerLogsTools} from './tools/logs.js'
import {registerMeasureTools} from './tools/measure.js'
import {registerMenuTools} from './tools/menu.js'
import {registerMetaTools} from './tools/meta.js'
import {registerOptionTools} from './tools/option.js'
import {registerPageTools} from './tools/page.js'
import {registerPerformanceTools} from './tools/performance.js'
import {registerPatternTools} from './tools/pattern.js'
import {registerPluginTools} from './tools/plugin.js'
import {registerRoleTools} from './tools/role.js'
import {registerSnippetTools} from './tools/snippet.js'
import {registerStatusTools} from './tools/status.js'
import {registerTaxonomyTools} from './tools/taxonomy.js'
import {registerThemeTools} from './tools/theme.js'
import {registerThemeStyleTools} from './tools/theme-style.js'
import {SERVER_INSTRUCTIONS} from './instructions.js'
import {useStrictInputs} from './lib/strict-inputs.js'
import {registerValidateTools} from './tools/validate.js'

// Versioned together with the CLI (changesets `fixed`), so the package's own version is the truth.
const {version} = createRequire(import.meta.url)('../package.json') as {version: string}
const server = new McpServer({name: 'loopress', version}, {instructions: SERVER_INSTRUCTIONS})
useStrictInputs(server)

registerSnippetTools(server)
registerRouteTools(server)
registerHookTools(server)
registerBlockTools(server)
registerPageTools(server)
registerAppTools(server)
registerAcfTools(server)
registerMenuTools(server)
registerCptTools(server)
registerTaxonomyTools(server)
registerMetaTools(server)
registerRoleTools(server)
registerPatternTools(server)
registerOptionTools(server)
registerFormTools(server)
registerPluginTools(server)
registerThemeTools(server)
registerThemeStyleTools(server)
registerComposerTools(server)
registerBulkTools(server)
registerContentTools(server)
registerStatusTools(server)
registerDiffTools(server)
registerDoctorTools(server)
registerSmokeTools(server)
registerLogsTools(server)
registerPerformanceTools(server)
registerMeasureTools(server)
registerValidateTools(server)
registerProjectResources(server)

const transport = new StdioServerTransport()
await server.connect(transport)
