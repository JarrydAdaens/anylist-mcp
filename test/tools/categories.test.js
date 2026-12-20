import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register, selectCategory } from '../../src/tools/categories.js';
import { createMockServer } from './helpers.js';

test('category names resolve within a group and ambiguous edits fail', async () => {
  const group = identifier => ({ identifier, categories: [{ name: 'Fresh', categoryGroupId: identifier, identifier }] });
  const list = { name: 'Home', identifier: 'l', categoryGroups: [group('a'), group('b')] };
  assert.throws(() => selectCategory(list, 'fresh'), /ambiguous/);
  assert.equal(selectCategory(list, ' fresh ', 'b').identifier, 'b');
  const { server, handlers } = createMockServer();
  register(server, () => ({ forRequest: () => ({ connect: async () => list }) }));
  const result = await handlers.categories({ action: 'create_category', category_name: 'Milk' });
  assert.equal(result.isError, true);
  list.createCategory = async ({ name }) => ({ name, identifier: 'new' });
  list.findCategory = () => null;
  const create = () => handlers.categories({ action: 'create_category', category_name: 'Milk', group_id: 'b' });
  assert.match((await create()).content[0].text, /unverified/);
  list.findCategory = () => ({ category: { name: 'Milk' } });
  assert.equal((await create()).isError, undefined);
});
