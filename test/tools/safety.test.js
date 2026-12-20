import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerAllTools } from '../../src/tools/index.js';
import { createMockServer, MockAnyListClient } from './helpers.js';

function setup(confirm) {
  const { server, handlers } = createMockServer({ confirm });
  const client = new MockAnyListClient();
  registerAllTools(server, () => client);
  client._items = [{ name: 'Milk' }];
  client._recipes = [{ name: 'Soup' }];
  client._collections = [{ name: 'Lunch' }];
  client._events = [{ identifier: 'e' }];
  return { client, handlers };
}

for (const confirm of [false, undefined]) {
  test(confirm === false ? 'declining blocks all deletes' : 'missing elicitation blocks all deletes', async () => {
    const { handlers, client } = setup(confirm);
    const results = [
      await handlers.shopping({ action: 'delete_item', name: 'Milk' }),
      await handlers.recipes({ action: 'delete', name: 'Soup' }),
      await handlers.recipe_collections({ action: 'delete', name: 'Lunch' }),
      await handlers.meal_plan({ action: 'delete_event', event_id: 'e' }),
    ];
    for (const result of results) assert.match(result.content[0].text, /Cancelled|cannot confirm/);
    for (const data of [client._items, client._recipes, client._collections, client._events]) assert.equal(data.length, 1);
  });
}

test('duplicate create preserves the original recipe', async () => {
  const { handlers, client } = setup(true);
  const original = client._recipes[0];
  const result = await handlers.recipes({ action: 'create', name: 'Soup' });
  assert.equal(result.isError, true);
  assert.equal(client._recipes[0], original);
  assert.equal(client._recipes.length, 1);
});

test('account discovery does not require a default list', async () => {
  const { handlers, client } = setup();
  client._lists = [{ name: 'Family', uncheckedCount: 1 }];
  client.connect = () => { throw new Error('No list selected'); };
  assert.match((await handlers.shopping({ action: 'list_lists' })).content[0].text, /Family/);
  assert.match((await handlers.recipes({ action: 'list' })).content[0].text, /Soup/);
});

test('store assignment, invalid store, display and clearing', async () => {
  const { handlers, client } = setup();
  client._stores = [{ name: 'Shop' }];
  const assign = store_name => handlers.shopping({ action: 'set_item_store', name: 'Milk', store_name });
  await assign('Shop');
  assert.equal(client._items[0].store, 'Shop');
  assert.equal((await assign('Missing')).isError, true);
  assert.match((await handlers.shopping({ action: 'list_items' })).content[0].text, /Milk @Shop/);
  await assign();
  assert.equal(client._items[0].store, null);
});
