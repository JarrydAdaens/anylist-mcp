import { test } from 'node:test';
import assert from 'node:assert/strict';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import AnyList from '../../.anylist-client/index.js';
import AnyListClient from '../../src/anylist-client.js';
import { registerAllTools } from '../../src/tools/index.js';
import { planEdits } from '../../src/shopping-items.js';

async function fixture(t) {
  const wrapper = new AnyListClient({ username: 'fixture', password: 'unused', defaultListName: 'Groceries' });
  const client = wrapper.client = new AnyList({ email: 'test@example.invalid', password: 'unused', credentialsFile: null, userDataFile: null });
  const pb = client.protobuf;
  const stores = [{ identifier: 'a', name: 'Shop' }, { identifier: 'b', name: 'Market' }];
  const items = [{ identifier: 'i', name: 'Milk', checked: true, details: 'Full cream',
    quantityPb: { rawQuantity: '5' }, storeIds: ['a'], productUpc: '001234',
    prices: [{ storeId: 'a', amount: 3 }], photoIds: ['photo'] }];
  const data = { shoppingListsResponse: {
    newLists: [{ identifier: 'l', name: 'Groceries', items }],
    listResponses: [{ listId: 'l', stores }]
  }, mealPlanningCalendarResponse: { calendarId: 'cal' } };
  const writes = [];
  client.uid = 'user';
  client.client = { post: async (url, { body } = {}) => {
    if (url === 'data/user-data/get') return { body: new pb.PBUserDataResponse(data).toBuffer() };
    assert.equal(url, 'data/shopping-lists/update');
    const buffer = body.getBuffer();
    const bytes = buffer.subarray(buffer.indexOf('\r\n\r\n') + 4, buffer.lastIndexOf('\r\n--'));
    const batch = pb.PBListOperationList.decode(bytes);
    writes.push(batch.operations);
    return {};
  }};
  await client.getLists();
  await wrapper.connect();
  const server = new McpServer({ name: 'test', version: '1' });
  registerAllTools(server, () => wrapper);
  const remote = new Client({ name: 'test', version: '1' });
  const [left, right] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(left), remote.connect(right)]);
  t.after(() => remote.close());
  const call = (name, args) => remote.callTool({ name, arguments: args });
  return { wrapper, items, writes, remote, call, client };
}

test('MCP discovery and search include checked history, native metadata and pagination', async t => {
  const { remote, call, items } = await fixture(t);
  const tools = (await remote.listTools()).tools;
  assert.ok(tools.find(tool => tool.name === 'save_items').inputSchema.properties.items);
  items.push({ identifier: 'j', name: 'Milk' });
  const result = await call('find_items', { queries: ['mil'], limit: 1 });
  const page = JSON.parse(result.content[0].text);
  assert.equal(page.next_offset, 1);
  assert.deepEqual(page.stores, ['Shop', 'Market']);
  assert.equal(page.items[0].barcode, '001234');
  assert.equal(page.items[0].checked, true);
  assert.equal(page.items[0].prices[0].store, 'Shop');
  const active = await call('find_items', { include_checked: false });
  assert.equal(JSON.parse(active.content[0].text).items[0].item_id, 'j');
});

test('MCP verifies native field edits by ID and reports a price the service failed to save', async t => {
  const { call, client, items, writes } = await fixture(t);
  const post = client.client.post;
  client.client.post = async (...args) => {
    const result = await post(...args);
    if (writes.length) Object.assign(items[0], { checked: false, quantityPb: { rawQuantity: '2' },
      packageSizePb: { rawPackageSize: '3 L' }, productUpc: '000567', storeIds: ['a','b'] });
    return result;
  };
  const result = await call('save_items', { items: [{ item_id: 'i', checked: false, quantity: 2,
    package_size: '3 L', barcode: '000567', stores: ['Market','Shop'], prices: [{ store: 'Market', amount: 2.5 }] }] });
  assert.equal(result.isError, true);
  const [saved] = JSON.parse(result.content[0].text);
  assert.deepEqual(saved.mismatches, ['prices']);
  assert.equal(saved.notes, 'Full cream');
  const ops = Object.fromEntries(writes[0].map(o => [o.metadata.handlerId, o]));
  assert.equal(ops['set-list-item-quantity-v2'].listItem.quantityPb.amount, '2');
  assert.equal(ops['set-list-item-package-size'].listItem.packageSizePb.unit, 'L');
  assert.equal(ops['set-list-item-product-upc'].updatedValue, '000567');
  assert.equal(ops['save-item-price'].itemPrice.storeId, 'b');
  assert.equal(ops['add-list-item-store-id'].updatedValue, 'b');
  assert.equal(ops['set-list-item-checked'].updatedValue, 'n');
  assert.equal(writes[0].length, 6);
});

test('preflight rejects bad fields, ambiguity, unknown IDs, stores and repeated targets without writing', async t => {
  const { call, items, writes } = await fixture(t);
  items.push({ identifier: 'j', name: 'MILK', checked: true });
  for (const patch of [{ name: 'milk', create_if_missing: true }, { item_id: 'missing' },
    { item_id: 'j', stores: ['Missing'] }, { name: 'New' }, { item_id: 'i', notes: 'again' },
    { item_id: 'j', barcode: 123 }, { item_id: 'j', packageSize: '1 kg' }]) {
    const result = await call('save_items', { items: [{ item_id: 'i', checked: false }, patch] });
    assert.equal(result.isError, true);
  }
  assert.equal(writes.length, 0);
});

test('explicit creation and clears use separate scoped operations', async t => {
  const { wrapper, items } = await fixture(t);
  const { operations } = planEdits({ list: wrapper.targetList, items }, [
    { name: 'Eggs', create_if_missing: true, quantity: 1, package_size: '12-pack', category: 'dairy' },
    { item_id: 'i', stores: [], barcode: '', prices: [{ store: 'Shop', amount: null }] }
  ]);
  assert.equal(operations[0].metadata.handlerId, 'add-shopping-list-item');
  assert.equal(operations[1].listItemId, operations[0].listItem.identifier);
  assert.equal(operations[2].listItem.packageSizePb.unit, 'pack');
  assert.equal(operations[3].listItem.categoryMatchId, 'dairy');
  assert.equal(operations[4].updatedValue, '');
  assert.equal(operations[5].metadata.handlerId, 'remove-list-item-store-id');
  assert.deepEqual(operations[6].itemPrice, { storeId: 'a' });
});

test('a new entry and a reactivation share one verified batch and preserve the existing store', async t => {
  const { client, items, writes, call } = await fixture(t);
  const post = client.client.post;
  client.client.post = async (...args) => {
    const result = await post(...args);
    if (args[0] === 'data/shopping-lists/update') {
      const create = writes[0].find(o => o.metadata.handlerId === 'add-shopping-list-item');
      items.push({ ...create.listItem, categoryMatchId: 'produce' });
      items[0].checked = false;
    }
    return result;
  };
  const result = await call('save_items', { items: [
    { name: 'milk', checked: false },
    { name: 'Apples', category: 'produce', create_if_missing: true }
  ] });
  assert.ok(!result.isError, result.content[0].text);
  const [milk, apples] = JSON.parse(result.content[0].text);
  assert.deepEqual(milk.stores, ['Shop']);
  assert.equal(milk.quantity, '5');
  assert.equal(apples.category, 'produce');
  assert.equal(writes.length, 1);
});

test('custom categories retain assignments from other groups', async t => {
  const { wrapper, items } = await fixture(t);
  const list = wrapper.targetList;
  list.categoryGroups = [{ identifier: 'food', categories: [{ identifier: 'cheese' }] }];
  items[0].categoryAssignments = [{ categoryGroupId: 'other', categoryId: 'cold' }];
  const { operations } = planEdits({ list, items }, [{ item_id: 'i', category_id: 'cheese' }]);
  const stable = operations[0].listItem.categoryAssignments[1].identifier;
  assert.match(stable, /^[a-f0-9]{12}5[a-f0-9]{19}$/);
  const again = planEdits({ list, items }, [{ item_id: 'i', category_id: 'cheese' }]);
  assert.equal(again.operations[0].listItem.categoryAssignments[1].identifier, stable);
  assert.deepEqual(operations[0].listItem.categoryAssignments.map(a => a.categoryId), ['cold', 'cheese']);
  assert.deepEqual(operations[0].listItem.photoIds, ['photo']);
});

test('legacy add preserves omitted quantities and uses v2 for explicit changes', async t => {
  const { wrapper, items, writes, client } = await fixture(t);
  const post = client.client.post;
  client.client.post = async (...args) => {
    const r = await post(...args);
    if (writes.length) items[0].checked = false;
    if (writes.length === 2) items[0].quantityPb.rawQuantity = '2';
    return r;
  };
  await wrapper.addItem('Milk');
  assert.deepEqual(writes[0].map(o => o.metadata.handlerId), ['set-list-item-checked']);
  await wrapper.addItem('Milk', 2);
  assert.equal(writes[1][0].metadata.handlerId, 'set-list-item-quantity-v2');
});

test('failed save does not attempt a follow-up store assignment', async t => {
  const { wrapper, client } = await fixture(t);
  const post = client.client.post;
  let attempts = 0;
  client.client.post = async (url, options) => {
    if (options) { attempts++; throw new Error('save failed'); }
    return post(url);
  };
  await assert.rejects(wrapper.addItem('Milk', 1, null, 'other', 'Market'), /save failed/);
  assert.equal(attempts, 1);
});
