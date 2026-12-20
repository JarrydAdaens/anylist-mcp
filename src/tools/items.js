import { z } from 'zod';
import { errorResponse, textResponse } from './helpers.js';
import { valid_categories } from './shopping.js';
import { describeItem, saveItems, snapshot } from '../shopping-items.js';

const label = z.string().trim().min(1);
const list_name = label.optional().describe('Defaults to the configured list.');
const price = z.strictObject({
  store: label.optional().describe('Omit for the general price.'),
  amount: z.number().nonnegative().nullable().describe('Unit price in local currency. Null removes this price.'),
  details: z.string().optional()
});

export const edit = z.strictObject({
  item_id: label.optional().describe('ID from find_items. Use instead of name for exact targeting.'),
  name: label.optional().describe('Exact name, ignoring case. Prefers an active match.'),
  create_if_missing: z.boolean().optional().describe('Only set after checking history for equivalent names.'),
  new_name: label.optional(),
  checked: z.boolean().optional().describe('False reactivates the original item. Omit to keep current state.'),
  quantity: z.union([z.number().positive(), label]).nullable().optional().describe('Count of packages, e.g. 2. Null clears.'),
  package_size: label.nullable().optional().describe('Size of ONE package, e.g. 3 L or 1 kg. Null clears.'),
  notes: z.string().optional().describe('Description for brand or type only, e.g. Mild. Empty clears.'),
  category: z.enum(valid_categories).optional(),
  category_id: label.optional().describe('Custom category ID from find_items, instead of category.'),
  stores: z.array(label).optional().describe('Complete set of store names. [] clears. Omit to preserve.'),
  prices: z.array(price).min(1).optional().describe('Only listed prices change. Never guess prices.'),
  barcode: z.string().trim().regex(/^\d*$/).optional().describe('Digits as text, preserving leading zeros. Empty clears.')
}).refine(p => Boolean(p.name) !== Boolean(p.item_id), 'Specify exactly one of name and item_id.')
  .refine(p => !p.create_if_missing || (!!p.name && !p.new_name), 'Creation requires name and no rename.')
  .refine(p => !(p.category && p.category_id), 'Choose category or category_id.');

export function register(server, getClient) {
  server.registerTool('find_items', {
    title: 'Find grocery items and inspect their fields',
    description: 'Search active AND checked-off items before adding groceries. Returns IDs, native item fields, available stores and category IDs. Use save_items to reuse matches.',
    inputSchema: {
      list_name,
      queries: z.array(label).optional().describe('Match any substring of name, description or barcode. Omit to browse.'),
      item_ids: z.array(label).optional(),
      include_checked: z.boolean().default(true),
      offset: z.number().int().nonnegative().default(0),
      limit: z.number().int().min(1).max(100).default(40)
    }
  }, async ({ list_name, queries, item_ids, include_checked = true, offset = 0, limit = 40 }) => {
    try {
      const { list, items } = await snapshot(await getClient(), list_name);
      const matches = items.filter(i => (include_checked || !i.checked) &&
        (!item_ids || item_ids.includes(i.identifier)) &&
        (!queries || queries.some(q => [i.name, i.details, i.productUpc].some(s =>
          s?.toLowerCase().includes(q.toLowerCase())))));
      return textResponse(JSON.stringify({
        list: list.name, stores: list.stores.map(s => s.name),
        categories: list.categoryGroups.flatMap(g => g.categories.map(c => ({
          group: g.name, category_id: c.identifier, name: c.name, category: c.systemCategory
        }))),
        total: matches.length, next_offset: offset + limit < matches.length ? offset + limit : null,
        items: matches.slice(offset, offset + limit).map(i => describeItem(list, i))
      }));
    } catch (error) {
      return errorResponse(error.message);
    }
  });

  server.registerTool('save_items', {
    title: 'Edit, reactivate or create grocery items',
    description: `Use find_items first. Reuse existing entries by item_id, setting checked=false to reactivate.
Create only genuinely new items with name and create_if_missing=true. Omitted fields are preserved.
For two 3 L bottles use quantity=2, package_size="3 L". Keep brands/types in notes and shops in stores.
Returns refreshed records with mismatches. On errors check find_items before retrying. Batches are not atomic.`,
    inputSchema: { list_name, items: z.array(edit).min(1).max(100) }
  }, async ({ list_name, items }) => {
    try {
      const result = await saveItems(await getClient(), list_name, items);
      const response = result.some(i => i.mismatches.length) ? errorResponse : textResponse;
      return response(JSON.stringify(result));
    } catch (error) {
      return errorResponse('Save failed. Check find_items before retrying. ' + error.message);
    }
  });
}
