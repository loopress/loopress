import type * as OclifCore from '@oclif/core'

import {describe, expect, it, vi} from 'vitest'

import List from '../../../src/commands/project/list.js'
import {configManager} from '../../../src/config/project-config.manager.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'

// Colors are off without a terminal: tag each colored span with its color instead, so the
// highlighting of the current project and the default environment is part of the contract.
vi.mock('@oclif/core', async (importOriginal) => {
  const actual = await importOriginal<typeof OclifCore>()
  return {...actual, ux: {...actual.ux, colorize: (color: string, text: string) => `<${color}>${text}</>`}}
})

describe('project list colors', () => {
  it('highlights the current project in green and the default environment in cyan', async () => {
    vi.spyOn(configManager, 'listProjects').mockReturnValue([
      {addedAt: '2024-01-01', environments: {}, id: 'acme', isCurrent: true, name: 'Acme'},
      {addedAt: '2024-01-01', environments: {}, id: 'beta', isCurrent: false, name: 'Beta'},
    ])
    vi.spyOn(configManager, 'listEnvironments').mockImplementation((id) =>
      id === 'acme'
        ? [
            {addedAt: '2024-01-01', isDefault: true, name: 'production', type: 'production', url: 'https://acme.test'},
            {addedAt: '2024-01-01', isDefault: false, name: 'staging', type: 'staging', url: 'https://staging.acme.test'},
          ]
        : [],
    )
    const cmd = new List([], fakeOclifConfig)
    const {log} = silenceLogs(cmd)

    await cmd.run()

    expect(log.mock.calls).toEqual([
      ['<green>●</> <green>Acme</> <green>[current]</>'],
      [`  <cyan>·</> <cyan>${'production'.padEnd(15)}</> <dim>https://acme.test</> <cyan>[default]</>`],
      [`  <dim>·</> <dim>${'staging'.padEnd(15)}</> <dim>https://staging.acme.test</>`],
      [''],
      ['<dim>○</> Beta'],
      [''],
    ])
  })
})
