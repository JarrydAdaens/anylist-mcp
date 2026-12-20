// Adapt a copy of the pinned CommonJS library without editing the submodule.
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';

const source = 'anylist-js/lib';
const output = '.anylist-client';
mkdirSync(output, { recursive: true });
writeFileSync(output + '/package.json', '{"type":"commonjs"}\n');
for (const file of readdirSync(source)) {
  if (/\.(js|json)$/.test(file)) copyFileSync(source + '/' + file, output + '/' + file);
}
function replace(file, from, to) {
  const path = output + '/' + file;
  const code = readFileSync(path, 'utf8');
  if (!code.includes(from)) throw new Error('Unexpected AnyList client version in ' + file);
  writeFileSync(path, code.replace(from, to));
}
replace('uuid.js', "require('uuid/v4')", "require('node:crypto').randomUUID");
replace('index.js', "require('protobufjs')", "require('../src/protobuf.cjs')");
replace('index.js', "protobuf.newBuilder({}).import(definitions).build('pcov.proto')", "protobuf(definitions)");

// anylist-js #23: a refresh must see the result of an ongoing sync.
replace('index.js', 'this._userDataStale || !this._webSocketOpen',
  'this._userDataStale || !this._webSocketOpen || Boolean(this._userDataRequest)');
