import AnyListClient from '../src/anylist-client.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changeList } from '../src/lists.js';
import { pb, formPart } from './anylist-stand-in.js';

test('create, rename and confirmed removal target the same list ID', async () => {
  const listFolders = new Map();
  const api = { protobuf: pb, uid: 'u', lists: [], _userData: { listFolders },
    getListById: id => api.lists.find(l => l.identifier === id), getLists: async () => {},
    client: { async post(url, { body }) {
      const bytes = formPart(body.getBuffer(), 'operations');
      if (url === 'data/list-folders/update') {
        const [op] = pb.PBListFolderOperationList.decode(bytes).operations;
        assert.equal(op.originalParentFolderId, 'parent');
        assert.equal(op.folderItems[0].identifier, api.lists[0].identifier);
        api.lists = [];
      } else {
        const [op] = pb.PBListOperationList.decode(bytes).operations;
        if (op.list) api.lists.push(op.list);
        else api.getListById(op.listId).name = op.updatedValue;
      }
    } } };
  const client = { client: api, refreshLists: async () => {} };
  await changeList(client, 'create_list', 'Work');
  await assert.rejects(changeList(client, 'create_list', 'work'), /unique/);
  await changeList(client, 'rename_list', 'Work', 'Office');
  listFolders.set('parent', { identifier: 'parent', items: api.lists });
  await changeList(client, 'delete_list', 'Office', null, () => false);
  assert.equal(api.lists.length, 1);
  await changeList(client, 'delete_list', 'Office', null, () => true);
  assert.equal(api.lists.length, 0);
});

test('store creation rejects duplicates and checks the new store ID', async () => {
  const client = new AnyListClient();
  client.client = { protobuf: pb, uid: 'u' };
  const list = client.targetList = { identifier: 'l', name: 'Home', stores: [{ name: 'Local' }] };
  client.connect = async () => list;
  list._postCategoryOps = async ([op]) => {
    const write = pb.PBListOperation.decode(op.toBuffer());
    assert.equal(write.metadata.handlerId, 'new-store');
    list.stores.push(write.updatedStore);
  };
  await assert.rejects(client.createStore('LOCAL'), /unique/);
  assert.equal((await client.createStore('Bakery')).name, 'Bakery');
});
