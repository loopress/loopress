import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, output, test} from './helpers/environment.js'
import {authHeader, restDelete, restPut, uniqueSlug} from './helpers/rest.js'

// Types a key as a gateway's settings screen does: the option resource itself refuses to write one.
function settingsRoute(slug: string, name: string): string {
  return `<?php

declare(strict_types=1);

final class ${slug.replaceAll('-', '_')}
{
    public function post(): array
    {
        update_option('${name}', ['client_secret' => 'invented-e2e', 'title' => 'PayPal']);

        return ['saved' => true];
    }

    public function delete(): array
    {
        delete_option('${name}');

        return ['removed' => true];
    }
}
`
}

test('a credential field is refused, and the other tracked options still pull and push', async ({projectDir, request, runCli, wp}) => {
  const secret = `e2e_opt_gateway_${Date.now()}`
  const plain = `e2e_opt_plain_${Date.now()}`
  const file = (name: string) => join(projectDir, 'options', `${name}.json`)
  const put = async (name: string, value: unknown) => {
    const response = await restPut(request, wp, `loopress/v1/options/${name}`, {value})
    expect(response.ok(), await response.text()).toBe(true)
  }

  const slug = uniqueSlug('e2e-gateway-')
  mkdirSync(join(projectDir, 'routes'), {recursive: true})
  writeFileSync(join(projectDir, 'routes', `${slug}.php`), settingsRoute(slug, secret))
  const deployed = await runCli(['route', 'push'])
  expect(deployed.exitCode, output(deployed)).toBe(0)

  try {
    await put(secret, {client_secret: '', title: 'PayPal'})
    await put(plain, {title: 'before'})
    const tracked = await runCli(['option', 'add', secret, plain])
    expect(tracked.exitCode, output(tracked)).toBe(0)

    // The key is typed in wp-admin after the option was tracked.
    const untracked = await runCli(['option', 'rm', secret, '--local-only'])
    expect(untracked.exitCode, output(untracked)).toBe(0)
    const typed = await request.post(`${wp.url}/wp-json/loopress-api/v1/${slug}`, {headers: {Authorization: authHeader(wp)}})
    expect(typed.status()).toBe(200)

    const added = await runCli(['option', 'add', secret])
    expect(added.exitCode, output(added)).not.toBe(0)
    expect(output(added)).toContain('client_secret')
    expect(output(added)).not.toContain('invented-e2e')
    expect(existsSync(file(secret))).toBe(false)

    // The same file as an older plugin would have left it.
    writeFileSync(file(secret), JSON.stringify({autoload: 'on', name: secret, value: {client_secret: 'invented-e2e'}}) + '\n')
    await put(plain, {title: 'after'})

    const pull = await runCli(['option', 'pull', '--overwrite'])
    expect(pull.exitCode, output(pull)).toBe(0)
    expect(output(pull)).toContain('replace it at the provider')
    expect(readFileSync(file(plain), 'utf8')).toContain('after')

    const diff = await runCli(['option', 'diff'])
    expect(diff.exitCode, output(diff)).toBe(0)
    expect(output(diff)).toContain('client_secret')
    expect(output(diff)).not.toContain('invented-e2e')

    writeFileSync(file(plain), readFileSync(file(plain), 'utf8').replace('after', 'pushed'))
    const push = await runCli(['option', 'push'])
    expect(push.exitCode, output(push)).not.toBe(0)
    expect(output(push)).toContain(`Failed to push ${secret}`)
    expect(output(push)).not.toContain('invented-e2e')

    const check = await runCli(['option', 'diff'])
    expect(check.exitCode, output(check)).toBe(0)
  } finally {
    await restDelete(request, wp, `loopress/v1/options/${plain}`)
    await request.delete(`${wp.url}/wp-json/loopress-api/v1/${slug}`, {headers: {Authorization: authHeader(wp)}})
    await runCli(['route', 'rm', slug, '--yes'])
  }
})
