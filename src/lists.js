import { randomUUID } from 'node:crypto';
import FormData from 'form-data';

export async function changeList(wrapper, action, name, newName, confirm) {
  if (!name?.trim()) throw new Error('Explicit list_name required.');
  await wrapper.refreshLists();
  const api = wrapper.client;
  const pb = api.protobuf;
  const create = action === 'create_list';
  const remove = action === 'delete_list';
  const target = create ? name.trim() : newName?.trim();
  const matches = api.lists.filter(l => l.name === name);
  if (!create && matches.length !== 1) throw new Error('Missing or ambiguous list_name.');
  if (!remove && (!target || api.lists.some(l => l.name.trim().toLowerCase() === target.toLowerCase()))) {
    throw new Error('Provide a unique, non-empty list name.');
  }
  const id = create ? randomUUID() : matches[0].identifier;
  const metadata = { operationId: randomUUID(), userId: api.uid };
  let batch;
  if (remove) {
    const folders = [...api._userData.listFolders.values()].filter(folder =>
      folder.items.some(i => i.identifier === id && !i.itemType));
    if (folders.length !== 1) throw new Error('Could not verify the parent folder. Delete in AnyList.');
    if (!await confirm('Permanently delete list "' + name + '" and all its items?')) return 'Cancelled.';
    batch = new pb.PBListFolderOperationList({ operations: [{
      metadata: { ...metadata, handlerId: 'delete-folder-items' },
      originalParentFolderId: folders[0].identifier,
      folderItems: [{ itemType: 0, identifier: id }]
    }] });
  } else {
    batch = new pb.PBListOperationList({ operations: [{
      metadata: { ...metadata, handlerId: create ? 'new-shopping-list' : 'rename-list' },
      listId: id,
      ...(create ? { list: { identifier: id, name: target, timestamp: Date.now() / 1000,
        creator: api.uid, logicalClockTime: 1, allowsMultipleListCategoryGroups: true } }
        : { updatedValue: target })
    }] });
  }
  const body = new FormData();
  body.append('operations', batch.toBuffer());
  await api.client.post(remove ? 'data/list-folders/update' : 'data/shopping-lists/update', { body });
  await api.getLists(true);
  const saved = api.getListById(id);
  if (remove ? !!saved : saved?.name !== target) throw new Error('Change unverified. Check AnyList before retrying.');
  return remove ? 'Deleted ' + name : (create ? 'Created ' : 'Renamed to ') + target;
}
