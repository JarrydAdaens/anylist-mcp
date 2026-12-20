import { createHash, randomUUID } from 'node:crypto';
import FormData from 'form-data';

// AnyList uses UUIDv5 without hyphens for group assignments and rules.
export function categoryKey(name, namespace) {
  const hash = createHash('sha1').update(Buffer.from(namespace, 'hex')).update(name).digest();
  hash[6] = (hash[6] & 15) | 0x50;
  hash[8] = (hash[8] & 63) | 0x80;
  return hash.subarray(0, 16).toString('hex');
}

const key = s => s.trim().toLowerCase();
const same = (a, b) => key(a) === key(b);

// The pinned library's Item wrapper drops package sizes, prices and UPCs.
// Read the original messages and keep list selection local to each request.
export async function snapshot(wrapper, listName) {
  let name = listName || wrapper.defaultListName;
  const connected = wrapper.client;
  await wrapper.login();
  const client = wrapper.client;
  if (connected) await client.getLists(true);
  if (!name && client.lists.length === 1) name = client.lists[0].name;
  if (!name) throw new Error('Specify list_name.');
  const lists = client.lists.filter(l => same(l.name, name));
  if (lists.length !== 1) throw new Error('List missing or ambiguous: ' + name);
  const [list] = lists;
  const raw = client._userData.shoppingLists.get(list.identifier);
  if (wrapper.targetList?.identifier === list.identifier) wrapper.targetList = list;
  return { list, items: raw.items };
}

function storeName(list, id) {
  return list.stores.find(s => s.identifier === id)?.name ?? id ?? null;
}

function storeId(list, name) {
  const matches = list.stores.filter(s => same(s.name, name));
  if (matches.length !== 1) throw new Error('Unknown or ambiguous store: ' + name);
  return matches[0].identifier;
}

export function describeItem(list, i) {
  const q = i.quantityPb;
  const p = i.packageSizePb;
  return {
    item_id: i.identifier, name: i.name, checked: Boolean(i.checked),
    quantity: q?.rawQuantity || [q?.amount, q?.unit].filter(Boolean).join(' ') || i.deprecatedQuantity || null,
    package_size: p?.rawPackageSize || [p?.size, p?.unit, p?.packageType].filter(Boolean).join(' ') || null,
    category: i.categoryMatchId || 'other',
    category_ids: (i.categoryAssignments || []).map(a => a.categoryId),
    notes: i.details || '', barcode: i.productUpc || '',
    stores: (i.storeIds || []).map(id => storeName(list, id)),
    prices: (i.prices || []).map(p => ({
      store: storeName(list, p.storeId), amount: p.amount, details: p.details, date: p.date
    }))
  };
}

function measure(value, quantity) {
  const raw = String(value).trim();
  const parts = raw.match(/^(\d+(?:[.,]\d+)?)\s*([^\s\d/].*)?$/);
  const number = parts?.[1];
  const unit = parts?.[2]?.replace(/^-/, '').trim();
  return quantity ? { rawQuantity: raw, amount: number, unit }
    : { rawPackageSize: raw, size: number, unit };
}

function resolve(items, patch) {
  if (patch.item_id) {
    const item = items.find(i => i.identifier === patch.item_id);
    if (!item) throw new Error('Unknown item_id: ' + patch.item_id);
    return item;
  }
  const matches = items.filter(i => same(i.name, patch.name));
  const active = matches.filter(i => !i.checked);
  const candidates = active.length ? active : matches;
  if (candidates.length > 1) throw new Error('Multiple matches for ' + patch.name + '. Use find_items and item_id.');
  if (!candidates.length && !patch.create_if_missing) throw new Error('No match for ' + patch.name);
  return candidates[0];
}

// Build the entire batch before sending anything. Only send operations for
// explicitly supplied fields, preserving unrelated changes on shared lists.
export function planEdits({ list, items }, patches) {
  const operations = [];
  const expected = [];
  const seen = new Set();
  for (const patch of patches) {
    const existing = resolve(items, patch);
    const id = existing?.identifier || randomUUID();
    const token = existing ? id : 'new:' + key(patch.name);
    if (seen.has(token)) throw new Error('Repeated target in batch: ' + token);
    seen.add(token);
    const identity = { identifier: id, listId: list.identifier };
    const item = existing || { ...identity, name: patch.name, checked: false, userId: list.uid };
    const want = { item_id: id };
    const add = (handlerId, fields) => operations.push({
      metadata: { operationId: randomUUID(), handlerId, userId: list.uid },
      listId: list.identifier, listItemId: id, ...fields
    });
    if (!existing) {
      add('add-shopping-list-item', { listItem: item });
      want.name = item.name;
      want.checked = false;
    }
    for (const [field, attr, handler] of [
      ['new_name', 'name', 'name'], ['notes', 'details', 'details'],
      ['barcode', 'productUpc', 'product-upc'], ['checked', 'checked', 'checked']
    ]) {
      const value = patch[field];
      if (value === undefined) continue;
      want[field === 'new_name' ? 'name' : field] = value;
      if (value === (item[attr] ?? (field === 'checked' ? false : ''))) continue;
      add('set-list-item-' + handler, {
        updatedValue: field === 'checked' ? (value ? 'y' : 'n') : value,
        ...(field === 'barcode' && item.productUpc ? { originalValue: item.productUpc } : {})
      });
    }
    if (patch.quantity !== undefined) {
      const quantityPb = measure(patch.quantity ?? '', true);
      want.quantity = quantityPb.rawQuantity || null;
      add('set-list-item-quantity-v2', { listItem: {
        ...identity, quantityPb, deprecatedQuantity: quantityPb.rawQuantity
      } });
    }
    if (patch.package_size !== undefined) {
      const packageSizePb = measure(patch.package_size ?? '', false);
      want.package_size = packageSizePb.rawPackageSize || null;
      add('set-list-item-package-size', { listItem: { ...identity, packageSizePb } });
    }
    if (patch.category) {
      want.category = patch.category;
      add('set-list-item-category-match-id', { originalValue: item.categoryMatchId || '',
        listItem: { ...item, categoryMatchId: patch.category } });
    }
    if (patch.category_id) {
      const found = list.findCategory(patch.category_id);
      if (!found) throw new Error('Unknown category_id: ' + patch.category_id);
      const group = found.group.identifier;
      const assignments = (item.categoryAssignments || []).filter(a => a.categoryGroupId !== group);
      const identifier = categoryKey(group, '08e5c5bdcd694454a1ffd611b6d9abc0');
      assignments.push({ identifier, categoryGroupId: group, categoryId: patch.category_id });
      want.category_id = patch.category_id;
      add('update-list-item-category-assignment', { listItem: { ...item, categoryAssignments: assignments } });
    }
    if (patch.stores) {
      const before = new Set(item.storeIds || []);
      const after = new Set(patch.stores.map(s => storeId(list, s)));
      for (const id of before) if (!after.has(id)) add('remove-list-item-store-id', { updatedValue: id });
      for (const id of after) if (!before.has(id)) add('add-list-item-store-id', { updatedValue: id });
      want.stores = [...after].map(id => storeName(list, id)).sort();
    }
    const priced = new Set();
    for (const price of patch.prices || []) {
      const id = price.store ? storeId(list, price.store) : null;
      if (priced.has(id)) throw new Error('Duplicate price for the same store.');
      priced.add(id);
      const old = item.prices?.find(p => (p.storeId || null) === id);
      const itemPrice = price.amount === null ? {} : { ...old, amount: price.amount };
      if (id) itemPrice.storeId = id;
      if (price.details !== undefined && price.amount !== null) itemPrice.details = price.details;
      add('save-item-price', { itemPrice });
      (want.prices ??= []).push({ ...price, store: storeName(list, id) });
    }
    expected.push(want);
  }
  return { operations, expected };
}

function matches(saved, field, value) {
  if (field === 'stores') return JSON.stringify([...saved.stores].sort()) === JSON.stringify(value);
  if (field === 'category_id') return saved.category_ids.includes(value);
  if (field === 'prices') return value.every(p => {
    const actual = saved.prices.find(a => (a.store || null) === p.store);
    return p.amount === null ? !actual : actual?.amount === p.amount &&
      (p.details === undefined || (actual.details || '') === p.details);
  });
  return saved[field] === value;
}

export async function saveItems(wrapper, name, patches) {
  const before = await snapshot(wrapper, name);
  const { list } = before;
  const { operations, expected } = planEdits(before, patches);
  if (operations.length) {
    const batch = new list.protobuf.PBListOperationList({ operations });
    const body = new FormData();
    body.append('operations', batch.toBuffer());
    await list.client.post('data/shopping-lists/update', { body });
  }
  const after = operations.length ? await snapshot(wrapper, name) : before;
  if (after.list.identifier !== list.identifier) throw new Error('List changed during verification.');
  return expected.map(want => {
    const row = after.items.find(i => i.identifier === want.item_id);
    if (!row) return { item_id: want.item_id, mismatches: ['missing item'] };
    const saved = describeItem(after.list, row);
    const mismatches = Object.keys(want).filter(k => !matches(saved, k, want[k]));
    return { ...saved, mismatches };
  });
}
