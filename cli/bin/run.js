#!/usr/bin/env node

import {execute} from '../dist/core/execute.js'

await execute(process.argv.slice(2), import.meta.url)
