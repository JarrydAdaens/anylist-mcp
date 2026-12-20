import { test } from 'node:test';
import assert from 'node:assert/strict';
import AnyList from '../.anylist-client/index.js';
import AnyListClient from '../src/anylist-client.js';

// Synthetic fixtures encoded with the pinned client's original protobufjs 5.0.3.
const client = new AnyList({ email: 'test@example.invalid', password: 'test', credentialsFile: null, userDataFile: null });
const pb = client.protobuf;

test('loads a legacy user response with an item and assigned store', async () => {
  const hex = '0a2f0a1d0a016c1a0947726f636572696573220d0a016d22044d696c6b82010173320e0a016c4a090a0173220453686f70';
  client.client = { post: async () => ({ body: Buffer.from(hex, 'hex') }) };
  await client.getLists(false);
  const wrapper = new AnyListClient({ username: 'test', password: 'test' });
  wrapper.client = client;
  await wrapper.connect('Groceries');
  const [item] = await wrapper.getItems();
  assert.equal(item.name, 'Milk');
  assert.equal(item.store, 'Shop');
});

test('serializes list edits with the original setters and wire format', () => {
  const op = new pb.PBListOperation();
  op.setMetadata({ operationId: 'abc', handlerId: 'remove-item', userId: 'u' });
  op.setListId('l');
  op.setListItemId('i');
  const ops = new pb.PBListOperationList();
  ops.setOperations([op]);
  assert.equal(ops.toBuffer().toString('hex'), '0a1d0a150a03616263120b72656d6f76652d6974656d1a017512016c1a0169');
});

test('preserves recipe ingredients and calendar dates across client versions', () => {
  const recipe = new pb.PBRecipe({ identifier: 'r', name: 'Test', ingredients: [{ name: 'Salt' }] });
  assert.equal(recipe.toBuffer().toString('hex'), '0a01721a04546573744206120453616c74');
  const event = pb.PBCalendarEvent.decode(Buffer.from('0a01652a04536f7570220a323032362d30312d3031', 'hex'));
  assert.equal(event.date, '2026-01-01');
  assert.equal(event.title, 'Soup');
});

test('missing optional values retain legacy null semantics', () => {
  const recipe = pb.PBRecipe.decode(Buffer.from('0a0172', 'hex'));
  assert.equal(recipe.name, null);
  assert.equal(recipe.rating, null);
});

test('a rate-limited initial sync leaves no live listener or cached client', async t => {
  const wrapper = new AnyListClient({ username: 'fixture', password: 'unused' });
  const login = t.mock.method(AnyList.prototype, 'login', async () => {});
  const socket = t.mock.method(AnyList.prototype, '_setupWebSocket', () => {});
  const sync = t.mock.method(AnyList.prototype, 'getLists', async () => { throw new Error('429'); });
  await assert.rejects(wrapper.login(), /429/);
  assert.deepEqual(login.mock.calls[0].arguments, [false]);
  assert.equal(socket.mock.callCount(), 0);
  assert.equal(wrapper.client, null);
  sync.mock.mockImplementation(async () => []);
  await wrapper.login();
  assert.equal(socket.mock.callCount(), 1);
});

test('refresh waits for an in-flight sync after its stale flag clears', async () => {
  const c = new AnyList({ email: 'test', password: 'test', credentialsFile: null, userDataFile: null });
  c._userData.loadedOnce = true;
  c._webSocketOpen = true;
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  c._userDataRequest = promise.finally(() => { c._userDataRequest = null; });
  let done = false;
  const read = c._getUserData(true).then(() => { done = true; });
  await new Promise(setImmediate);
  assert.equal(done, false);
  resolve();
  await read;
  assert.equal(done, true);
});

test('a native recipe save carries one complete operation', async () => {
  const api = new AnyList({ email: 'test', password: 'test', credentialsFile: null, userDataFile: null });
  api.uid = 'u';
  api.recipeDataId = 'd';
  const { formPart } = await import('./anylist-stand-in.js');
  let sent;
  api.client = { post: async (_, { body }) => {
    sent = pb.PBRecipeOperationList.decode(formPart(body.getBuffer(), 'operations'));
  } };
  const recipe = await api.createRecipe({ name: 'Soup', ingredients: [{ name: 'Stock', isHeading: true }] });
  await recipe.save();
  assert.equal(sent.operations.length, 1);
  assert.equal(sent.operations[0].metadata.handlerId, 'save-recipe');
  assert.equal(sent.operations[0].recipe.name, 'Soup');
  assert.equal(sent.operations[0].recipe.ingredients[0].isHeading, true);
});

test('headings survive both reading and changing an ingredient', async () => {
  const { default: Ingredient } = await import('../.anylist-client/ingredient.js');
  const line = new Ingredient({ name: 'Sauce', isHeading: true }, { protobuf: pb });
  assert.equal(line.isHeading, true);
  line.isHeading = false;
  assert.equal(line._encode().isHeading, false);
});
