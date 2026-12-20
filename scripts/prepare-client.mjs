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

// anylist-js #17. Membership operations apply to every ID in the payload.
replace('recipe-collection.js', '_encode() {', '_encode(recipeIds = this.recipeIds) {');
replace('recipe-collection.js', 'recipeIds: this.recipeIds,', 'recipeIds,');
replace('recipe-collection.js', 'async performOperation(handlerId)', 'async performOperation(handlerId, recipeIds)');
replace('recipe-collection.js', 'this._encode()', 'this._encode(recipeIds)');
replace('recipe-collection.js', "this.performOperation('remove-recipes-from-collection')",
  "this.performOperation('remove-recipes-from-collection', [recipeId])");

// anylist-js #21. Surface the heading flag already present in the wire data.
replace('ingredient.js', 'get rawIngredient()', `get isHeading() { return this._isHeading; }
  set isHeading(value) {
    this._isHeading = value;
    this._fieldsToUpdate.push('isHeading');
  }

  get rawIngredient()`);
