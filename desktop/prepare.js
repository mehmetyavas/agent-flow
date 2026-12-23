#!/usr/bin/env node
/** Puts the viewer and its one native module where the desktop bundle picks them up */
'use strict'
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')
const out = path.join(__dirname, 'server')
const pty = fs.realpathSync(path.join(root, 'node_modules', 'node-pty'))
const app = path.join(root, 'app', 'dist')
if (!fs.existsSync(path.join(app, 'app.js'))) throw new Error('Run `pnpm build:app` first')

fs.rmSync(out, { recursive: true, force: true })
fs.cpSync(app, path.join(out, 'dist'), { recursive: true })
for (const part of ['package.json', 'LICENSE', 'lib']) {
  fs.cpSync(path.join(pty, part), path.join(out, 'node_modules', 'node-pty', part), { recursive: true })
}
for (const dir of fs.readdirSync(path.join(pty, 'prebuilds')).filter(d => d.startsWith(process.platform))) {
  fs.cpSync(path.join(pty, 'prebuilds', dir), path.join(out, 'node_modules', 'node-pty', 'prebuilds', dir),
    { recursive: true, filter: f => !f.endsWith('.pdb') })
}
