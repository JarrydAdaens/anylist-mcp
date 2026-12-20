import { pb } from '../anylist-stand-in.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register, selectCategory, categoryGroups, rememberCategory } from '../../src/tools/categories.js';
import { createMockServer } from './helpers.js';

test('category names resolve within a group and ambiguous edits fail', async () => {
  const group = identifier => ({ identifier, categories: [{ name: 'Fresh', categoryGroupId: identifier, identifier }] });
  const list = { name: 'Home', identifier: 'l', stores: [{ identifier: 's', name: 'Market' }], categoryGroups: [group('a'), group('b')] };
  const filter = { storeIds: ['s'], listCategoryGroupId: 'b' };
  const state = { listStoreFilters: new Map([['l', new Map([['f', filter]])]]) };
  assert.deepEqual(categoryGroups(list, state).map(g => g.stores), [[], ['Market']]);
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

test('remembering categories respects preferences and verifies the returned rule', async () => {
  const state = { listSettings: new Map(), listCategorizationRules: new Map() };
  const client = { client: { protobuf: pb, _userData: state }, refreshLists: async () => {} };
  const list = { identifier: 'l', uid: 'u', _postCategoryOps: async ([op]) => {
    const rule = pb.PBListOperation.decode(op.toBuffer()).updatedCategorizationRule;
    state.listCategorizationRules.set('l', new Map([[rule.identifier, rule]]));
  } };
  const run = () => rememberCategory(client, list, 'Milk', { identifier: 'c', categoryGroupId: 'g' });
  state.listSettings.set('l', { shouldRememberItemCategories: false });
  await assert.rejects(run(), /disables/);
  state.listSettings.clear();
  assert.equal((await run()).itemName, 'milk');
});
