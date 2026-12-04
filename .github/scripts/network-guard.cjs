'use strict';
// Network guard for CI: tests must never reach OpenAI or ElevenLabs for real.
//
// CI preloads this file into every Node process that runs project code
// (npm ci, lint, npm test and everything they start):
//   NODE_OPTIONS=--require <repo>/.github/scripts/network-guard.cjs
//
// When code opens a connection to one of the hosts below, the guard stops it
// before anything is sent. The caller gets an error with code
// ERR_NETWORK_GUARD, the process exit code is set to 1, and the attempt is
// added to the file named in $NETWORK_GUARD_LOG. The last CI step fails when
// that file is not empty, so a test that catches the error still fails CI.
//
// Mocks that answer before a connection is opened keep working: a replaced
// global.fetch, nock, msw, undici's MockAgent, a local test server.
// Only the hosts below are blocked; localhost and all other hosts are not.
//
// Check it:  node .github/scripts/network-guard.cjs --self-test
// Use it:    NODE_OPTIONS="--require ./.github/scripts/network-guard.cjs" npm test

const fs = require('fs');
const net = require('net');

// Blocked: each of these domains and all of its subdomains.
const BLOCKED = [
  'openai.com', // api.openai.com
  'openai.azure.com', // Azure OpenAI
  'elevenlabs.io', // api.elevenlabs.io, api.us.elevenlabs.io, api.*.residency.elevenlabs.io
];

function isBlocked(host) {
  if (typeof host !== 'string') return false;
  const name = host.trim().toLowerCase().replace(/\.$/, '');
  return BLOCKED.some((domain) => name === domain || name.endsWith('.' + domain));
}

// socket.connect() is called as (options[, cb]) or (port[, host][, cb]), and
// inside Node as ([options, cb]). TLS also passes the hostname as servername.
function hostsOf(args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (first && typeof first === 'object') return [first.host, first.servername];
  return [args[1]];
}

function report(host) {
  const npmScript = process.env.npm_lifecycle_event ? `npm ${process.env.npm_lifecycle_event}: ` : '';
  const line = `${new Date().toISOString()} blocked ${host} (${npmScript}${process.argv.slice(1).join(' ') || 'node'}, pid ${process.pid})`;
  process.stderr.write(`\n[network-guard] ${line}\n[network-guard] Tests must mock OpenAI and ElevenLabs.\n`);
  process.exitCode = 1;
  const log = process.env.NETWORK_GUARD_LOG;
  if (!log) return;
  try {
    fs.appendFileSync(log, line + '\n');
  } catch (err) {
    process.stderr.write(`[network-guard] could not write ${log}: ${err.message}\n`);
  }
}

function install() {
  const connect = net.Socket.prototype.connect;
  if (connect.networkGuard) return; // loaded twice in one process
  function guardedConnect(...args) {
    const host = hostsOf(args).find(isBlocked);
    if (host === undefined) return connect.apply(this, args);
    report(host);
    const err = new Error(`network guard: blocked a real connection to ${host}. Tests must mock OpenAI and ElevenLabs.`);
    err.code = 'ERR_NETWORK_GUARD';
    process.nextTick(() => this.destroy(err)); // fails like a refused connection
    return this;
  }
  guardedConnect.networkGuard = true;
  net.Socket.prototype.connect = guardedConnect;
}

// Runs the probes in a child process preloaded exactly as in CI. Each probe
// swallows its error, like a test with a fallback would.
function selfTest() {
  const { spawnSync } = require('child_process');
  const os = require('os');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'network-guard-'));
  const log = path.join(dir, 'blocked.log');
  const probes = `
    const https = require('https'), net = require('net');
    const say = (name) => (result) => console.log(name + '=' + result);
    fetch('https://api.openai.com/v1/models')
      .then(() => 'reached-the-network', (e) => (e.cause || e).code)
      .then(say('fetch'));
    https.get('https://api.elevenlabs.io/v1/models', () => say('https')('reached-the-network'))
      .on('error', (e) => say('https')(e.code));
    const server = net.createServer((c) => c.end()).listen(0, '127.0.0.1', () => {
      net.connect(server.address().port, '127.0.0.1', function () {
        this.destroy(); server.close(); say('localhost')('connected');
      }).on('error', (e) => say('localhost')(e.code));
    });`;
  const child = spawnSync(process.execPath, ['-e', probes], {
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, NODE_OPTIONS: `--require "${__filename}"`, NETWORK_GUARD_LOG: log },
  });
  const got = Object.fromEntries((child.stdout || '').split('\n').filter(Boolean).map((l) => l.split('=')));
  const logged = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  fs.rmSync(dir, { recursive: true, force: true });
  const checks = [
    ['fetch to api.openai.com is blocked', got.fetch === 'ERR_NETWORK_GUARD'],
    ['https to api.elevenlabs.io is blocked', got.https === 'ERR_NETWORK_GUARD'],
    ['localhost is not blocked', got.localhost === 'connected'],
    ['both blocked calls are in the log', logged.includes('blocked api.openai.com') && logged.includes('blocked api.elevenlabs.io')],
    ['a caught block still exits with code 1', child.status === 1],
    ['subdomains are blocked', isBlocked('api.eu.residency.elevenlabs.io') && isBlocked('my-resource.openai.azure.com')],
    ['look-alike hosts are not blocked', !isBlocked('notopenai.com') && !isBlocked('api.openai.com.example.org')],
  ];
  for (const [name, ok] of checks) console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
  if (checks.every(([, ok]) => ok)) return console.log(`network guard works on Node ${process.version}`);
  console.log(`--- probe process: exit ${child.status}${child.error ? ` (${child.error.message})` : ''}\n${child.stdout}${child.stderr}`);
  process.exitCode = 1;
}

function runAsSelfTest() {
  if (!process.argv.includes('--self-test')) return false;
  try {
    return fs.realpathSync(process.argv[1]) === __filename;
  } catch {
    return false;
  }
}

if (runAsSelfTest()) selfTest();
else install();
