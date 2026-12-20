import { test } from 'node:test';
import assert from 'node:assert/strict';
import AnyList from '../.anylist-client/index.js';
import AnyListClient from '../src/anylist-client.js';

// Synthetic fixtures encoded with the pinned client's original protobufjs 5.0.3.
const client = new AnyList({ email: 'test@example.invalid', password: 'test', credentialsFile: null });
const pb = client.protobuf;

test('loads a legacy user response with an item and assigned store', async () => {
  const hex = '0a2f0a1d0a016c1a0947726f636572696573220d0a016d22044d696c6b82010173320e0a016c4a090a0173220453686f70';
  client._userData = pb.PBUserDataResponse.decode(Buffer.from(hex, 'hex'));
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

test('a failed save stops store assignment and reports the error', async () => {
  const wrapper = new AnyListClient();
  const item = { checked: true, save: async () => { throw new Error('save failed'); } };
  wrapper.targetList = { getItemByName: () => item };
  await assert.rejects(wrapper.addItem('Milk', 1, null, 'other', 'Shop'), /save failed/);
});

test('missing optional values retain legacy null semantics', () => {
  const recipe = pb.PBRecipe.decode(Buffer.from('0a0172', 'hex'));
  assert.equal(recipe.name, null);
  assert.equal(recipe.rating, null);
});

test('an omitted quantity preserves an existing item and a change fails before mutation', async () => {
  const wrapper = new AnyListClient();
  const item = { checked: true, quantity: '500 g', save: async () => {} };
  wrapper.targetList = { getItemByName: () => item };
  await assert.rejects(wrapper.addItem('Flour', 2), /Change the quantity/);
  assert.equal(item.checked, true);
  await wrapper.addItem('Flour');
  assert.equal(item.checked, false);
  assert.equal(item.quantity, '500 g');
});
