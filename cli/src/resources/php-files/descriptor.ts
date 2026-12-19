import type {ResourceDescriptor} from '../descriptor.js'

// The PHP files family: a recursive directory of PHP files pushed verbatim, a feature of Loopress
// Full. Its spec (`PhpFilesResource`, spec.ts) takes its id and directory from here.
function phpFilesDescriptor<const Id extends string>(id: Id, directory: NonNullable<ResourceDescriptor['directory']>, label: string) {
  return {availability: 'full', directory, id, push: {commandId: `${id}:push`, label}} as const satisfies ResourceDescriptor
}

export const ROUTE = phpFilesDescriptor('route', {configKey: 'routeDir', default: 'routes'}, 'REST routes')
export const HOOK = phpFilesDescriptor('hook', {configKey: 'hookDir', default: 'hooks'}, 'hooks')
