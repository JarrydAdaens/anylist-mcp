import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { saveItems, categoryKey } from '../shopping-items.js';
import { errorResponse, textResponse } from './helpers.js';
import { createElicitationHelpers } from './elicitation.js';

const key = s => s?.trim().toLowerCase();

export function categoryGroups(list, state) {
  const filters = [...(state?.listStoreFilters.get(list.identifier)?.values() ?? [])];
  return list.categoryGroups.map(group => ({
    ...group,
    stores: list.stores.filter(store => filters.some(filter =>
      filter.listCategoryGroupId === group.identifier && filter.storeIds.includes(store.identifier)
    )).map(store => store.name)
  }));
}

export function selectCategory(list, name, groupId) {
  const matches = list.categoryGroups.filter(g => !groupId || g.identifier === groupId)
    .flatMap(g => g.categories.filter(c => key(c.name) === key(name)));
  if (matches.length !== 1) throw new Error('Unknown or ambiguous category. Check list_categories and group_id.');
  return matches[0];
}

export async function rememberCategory(client, list, itemName, category) {
  const settings = client.client._userData.listSettings;
  const enabled = settings.get(list.identifier)?.shouldRememberItemCategories
    ?? settings.get('')?.shouldRememberItemCategories;
  if (enabled === false) throw new Error('This list disables remembered categories.');
  const name = key(itemName);
  if (!name) throw new Error('Specify item_name.');
  const group = category.categoryGroupId;
  const id = categoryKey(name + group + list.identifier, 'f4338133428d4f0b94027c9b23243f14');
  const pb = client.client.protobuf;
  await list._postCategoryOps([new pb.PBListOperation({
    metadata: { operationId: randomUUID(), userId: list.uid, handlerId: 'save-categorization-rule', operationClass: 5 },
    listId: list.identifier,
    updatedCategorizationRule: { identifier: id, listId: list.identifier, categoryGroupId: group,
      itemName: name, categoryId: category.identifier }
  })]);
  await client.refreshLists();
  const saved = client.client._userData.listCategorizationRules.get(list.identifier)?.get(id);
  if (saved?.categoryId !== category.identifier) throw new Error('Rule unverified. Check AnyList before retrying.');
  return saved;
}

export function register(server, getClient) {
  const { elicitListName } = createElicitationHelpers(server);
  const label = z.string().trim().min(1).optional();
  server.registerTool('categories', {
    title: 'Shopping categories',
    description: 'List category groups, create or rename a category, or assign an existing item by ID. Use remember_category with item_name for future additions. Use group_id for lists with multiple groups.',
    inputSchema: {
      action: z.enum(['list_categories', 'create_category', 'rename_category', 'remember_category', 'set_item_category']),
      list_name: label, store_name: label, group_id: label, category_name: label, new_name: label, item_name: label, item_id: label
    }
  }, async ({ action, list_name, store_name, group_id, category_name, new_name, item_name, item_id }) => {
    try {
      const client = (await getClient()).forRequest();
      const list = await client.connect(list_name, elicitListName);
      const available = categoryGroups(list, client.client?._userData);
      if (store_name) {
        const selected = available.filter(g => g.stores.some(s => key(s) === key(store_name)));
        if (selected.length !== 1 || (group_id && group_id !== selected[0].identifier)) {
          throw new Error('Store has no unique matching category group.');
        }
        group_id = selected[0].identifier;
      }
      if (action === 'list_categories') {
        const data = { list_name: list.name, groups: available.filter(g => !group_id || g.identifier === group_id) };
        return { ...textResponse(JSON.stringify(data)), structuredContent: data };
      }
      if (!category_name) throw new Error('Specify category_name.');
      const current = action === 'create_category' ? null : selectCategory(list, category_name, group_id);
      if (action === 'remember_category') {
        return textResponse(JSON.stringify(await rememberCategory(client, list, item_name, current)));
      }
      if (action === 'set_item_category') {
        if (!item_id) throw new Error('Use find_items and specify item_id.');
        const [saved] = await saveItems(client, list.name, [{ item_id, category_id: current.identifier }]);
        if (saved.mismatches.length) throw new Error('Category assignment unverified.');
        return textResponse(JSON.stringify(saved));
      }
      const groups = list.categoryGroups.filter(g => !(group_id || current) ||
        g.identifier === (group_id || current.categoryGroupId));
      if (groups.length !== 1) throw new Error('Specify a valid group_id.');
      const name = current ? new_name : category_name;
      if (!name || groups[0].categories.some(c => key(c.name) === key(name))) {
        throw new Error('Provide a unique category name.');
      }
      const changed = current ? await list.renameCategory(current.identifier, name)
        : await list.createCategory({ name, categoryGroupId: groups[0].identifier });
      const fresh = await client.connect(list.name);
      if (fresh.identifier !== list.identifier || fresh.findCategory(changed.identifier)?.category.name !== name) {
        throw new Error('Change unverified. Check categories before retrying.');
      }
      return textResponse(JSON.stringify(changed));
    } catch (error) { return errorResponse(error.message); }
  });
}
