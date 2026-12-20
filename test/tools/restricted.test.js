import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerAllTools } from '../../src/tools/index.js';
import { createMockServer, MockAnyListClient } from './helpers.js';

test('restricted servers expose one operation and never accept a list override', async () => {
  const client = new MockAnyListClient();
  const setup = profile => {
    const { server, handlers } = createMockServer();
    registerAllTools(server, () => client, profile);
    return handlers;
  };
  assert.throws(() => setup('typo'), /Unknown/);
  const reader = setup('list-reader');
  const adder = setup('list-adder');
  assert.deepEqual(Object.keys(reader), ['read_groceries']);
  assert.deepEqual(Object.keys(adder), ['add_groceries']);
  assert.equal((await adder.add_groceries({ names: ['Milk'] })).isError, true);
  client.defaultListName = 'Home';
  await adder.add_groceries({ names: ['Milk'], list_name: 'Other' });
  assert.equal(client.targetList.name, 'Home');
  const result = await reader.read_groceries({ list_name: 'Other' });
  assert.equal(result.structuredContent.items[0].name, 'Milk');
  assert.equal(client.targetList.name, 'Home');
});
