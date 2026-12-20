import { selectCategory } from './categories.js';
import { saveItems } from '../shopping-items.js';
import { STYLE_GUIDE_HINT } from '../style-guide.js';
import { changeList } from '../lists.js';
import { z } from "zod";
import { textResponse, errorResponse } from "./helpers.js";
import { createElicitationHelpers } from "./elicitation.js";

// Default categories recognized by anylist.
export const valid_categories = ["baby","bakery","beverages","breakfast-and-cereal","condiments-oils-and-salad-dressings",
  "cooking-and-baking","dairy","frozen-foods","grains-pasta-and-side-dishes",
  "health-and-personal-care","household-and-cleaning","meat","pet-supplies",
  "produce","seafood","snacks-cookies-and-candy","soups-and-canned-goods",
  "wine-beer-spirits","other"];

function buildDescription(stores) {
  const base = `${process.env.STYLE_GUIDE_FILE ? STYLE_GUIDE_HINT : ""} Manage AnyList shopping lists and items. Prefer find_items then save_items for grocery requests, duplicate names, quantities, package sizes, prices, barcodes and multiple stores. Actions:
- create_list, rename_list, delete_list: Explicit list_name required. Use new_name to rename.
- list_lists: Show all lists with item counts
- list_items: Show items on a list (grouped by category)
- add_item: Add an item to a list
- add_items: Add several items to a list in one call (use this instead of repeating add_item)
- set_item_store: Assign a store, or clear it by omitting store_name
- check_item: Check off (complete) an item
- uncheck_item: Uncheck a previously checked-off item (make it active again)
- delete_item: Permanently remove an item from a list
- get_favorites: Get favorite items for a list
- get_recents: Get recently added items for a list
- create_store: Create a store with store_name
- list_stores: list stores available for the list (if any)`;
  if (!stores || stores.length === 0) return base;
  const storeList = stores.map(s => s.name).join(', ');
  return `${base}\n\nAvailable stores: ${storeList}`;
}

async function validateStoreName(client, storeName) {
  if (!storeName) return { valid: true, message: null };
  const stores = client.getStores();
  const storeNames = stores.map(s => s.name.toLowerCase());
  if (!storeNames.includes(storeName.toLowerCase())) {
    return { valid: false, message: `Store "${storeName}" not found in list "${client.targetList.name}". Available stores: ${storeNames.join(", ")}.
    Create a new store from the web application or mobile app, then try again.` };
  }
  return { valid: true, message: null };
}

export function register(server, getClient) {
  const { elicitConfirmation, elicitListName, elicitItemChoice, elicitRequiredField } = createElicitationHelpers(server);

  function findPartialMatches(client, itemName, wantChecked = false) {
    const items = client.targetList.items || [];
    const lower = itemName.toLowerCase();
    return items
      .filter(i => Boolean(i.checked) === wantChecked && i.name.toLowerCase().includes(lower))
      .map(i => i.name);
  }

  async function resolveItemName(client, itemName) {
    const exact = client.targetList.getItemByName(itemName);
    if (exact) return exact.name;
    const matches = findPartialMatches(client, itemName);
    if (matches.length === 0) throw new Error(`Item "${itemName}" not found in list`);
    if (matches.length === 1) return matches[0];
    return await elicitItemChoice(itemName, matches);
  }

  // Symmetric to resolveItemName, but resolves against checked-off items —
  // used by uncheck_item, which only makes sense on an already-checked item.
  async function resolveCheckedItemName(client, itemName) {
    const exact = client.targetList.getItemByName(itemName);
    if (exact && exact.checked) return itemName;
    const matches = findPartialMatches(client, itemName, true);
    if (matches.length === 0) throw new Error(`No checked-off item matching "${itemName}" found in list`);
    if (matches.length === 1) return matches[0];
    return await elicitItemChoice(itemName, matches);
  }

  let lastStoreSignature = '';

  const registeredTool = server.registerTool("shopping", {
    title: "Shopping Lists & Items",
    description: buildDescription([]),
    inputSchema: {
      action: z.enum(["create_list", "rename_list", "delete_list", "list_lists", "list_items", "add_item", "add_items",
        "set_item_store", "check_item", "uncheck_item", "delete_item", "get_favorites", "get_recents", "create_store", "list_stores"]).describe("The shopping action to perform"),
      category_name: z.string().trim().min(1).optional().describe('Custom category for add_item. Use group_id to disambiguate.'),
      group_id: z.string().trim().min(1).optional(),
      new_name: z.string().trim().min(1).optional(),
      list_name: z.string().optional().describe("Name of the list (defaults to configured default list)"),
      name: z.string().optional().describe("Item name (required for add_item, set_item_store, check_item, uncheck_item, delete_item)"),
      items: z.array(z.union([
        z.string(),
        z.object({
          name: z.string(),
          quantity: z.union([z.number().min(1), z.string().min(1)]).optional(),
          notes: z.string().optional(),
          category: z.enum(valid_categories).optional(),
          store_name: z.string().optional(),
        })
      ])).optional().describe("Items to add (add_items only). Each entry is either a plain item name or an object with name/quantity/notes/category/store_name"),
      quantity: z.union([z.number().min(1), z.string().min(1)]).optional().describe("Count of packages. Use save_items for package size or existing items."),
      notes: z.string().optional().describe("Notes for the item (add_item only)"),
      include_checked: z.boolean().optional().describe("Include checked-off items (list_items only, default false)"),
      include_notes: z.boolean().optional().describe("Include notes for each item (list_items only, default false)"),
      category: z.enum(valid_categories).optional().describe("Category for the item (add_item only, defaults to 'other')"),
      store_name: z.string().optional().describe("Store to assign to this item (create_store, add_item and set_item_store; omit or leave blank to clear)"),
    }
  }, async (params) => {
    const { action, list_name, name, quantity, notes, include_checked, include_notes, category } = params;
    if (category && !valid_categories.includes(category)) {
      throw new Error(`Invalid input for field "category": "${category}". Valid categories are: ${valid_categories.join(", ")}`);
    }
    try {
      const client = (await getClient()).forRequest();
      switch (action) {
        case "create_list":
        case "rename_list":
        case "delete_list":
          return textResponse(await changeList(client, action, list_name, params.new_name, elicitConfirmation));
        case "list_lists": {
          const lists = await client.refreshLists();
          if (lists.length === 0) return textResponse("No lists found in the account.");
          const output = lists.map(l => `- ${l.name} (${l.uncheckedCount} unchecked items)`).join("\n");
          return textResponse(`Available lists (${lists.length}):\n${output}`);
        }
        case "list_items": {
          let resolvedListName = list_name;
          if (!resolvedListName && !client.defaultListName) {
            const lists = await client.refreshLists();
            if (lists.length === 1) resolvedListName = lists[0].name;
            if (lists.length > 1) {
              resolvedListName = await elicitListName(lists);
            }
          }
          await client.connect(resolvedListName);
          const stores = client.getStores();
          const sig = stores.map(s => s.name).join(',');
          if (sig !== lastStoreSignature) {
            lastStoreSignature = sig;
            registeredTool.update({ description: buildDescription(stores) });
          }
          const items = await client.getItems(include_checked || false, include_notes || false, true);
          if (items.length === 0) {
            return { structuredContent: { list_name: client.targetList.name, items }, ...textResponse(include_checked
              ? `List "${client.targetList.name}" is empty.`
              : `No unchecked items on list "${client.targetList.name}".`) };
          }
          const itemsByCategory = {};
          items.forEach(item => {
            const cat = item.category || 'other';
            if (!itemsByCategory[cat]) itemsByCategory[cat] = [];
            itemsByCategory[cat].push(item);
          });
          const itemList = Object.keys(itemsByCategory).sort().map(category => {
            const categoryItems = itemsByCategory[category].map(item => {
              const qRaw = item.quantity == null ? "" : String(item.quantity).trim();
              const qty = (qRaw && qRaw !== "1") ? ` (${qRaw})` : "";
              const status = item.checked ? " ✓" : "";
              const note = item.note ? ` [${item.note}]` : "";
              const store = item.store ? ` @${item.store}` : "";
              return `  - ${item.name}${qty}${status}${note}${store}`;
            }).join("\n");
            return `**${category}**\n${categoryItems}`;
          }).join("\n\n");
          return { ...textResponse(`Shopping list "${client.targetList.name}" (${items.length} items):\n${itemList}`),
            structuredContent: { list_name: client.targetList.name, items } };
        }
        case "add_item": {
          let itemName = name;
          if (!itemName) itemName = await elicitRequiredField("name", "What item would you like to add?");
          await client.connect(list_name, elicitListName);
          
          const {valid, message} = await validateStoreName(client, params.store_name);
          if (!valid)
            return errorResponse(message); 

          if (params.category_name) {
            if (category) throw new Error('Choose category or category_name.');
            const match = selectCategory(client.targetList, params.category_name, params.group_id);
            const [result] = await saveItems(client, client.targetList.name, [{
              name: itemName, checked: false, create_if_missing: true, category_id: match.identifier,
              notes, quantity, stores: params.store_name ? [params.store_name] : undefined
            }]);
            if (result.mismatches.length) throw new Error('Unverified fields: ' + result.mismatches.join(', '));
          } else {
            await client.addItem(itemName, quantity, notes || null, params.category || "other", params.store_name || null);
          }
          return textResponse(`Successfully added "${itemName}" to list "${client.targetList.name}"`);
        }
        case "add_items": {
          const entries = params.items;
          if (!entries || entries.length === 0) throw new Error(`Action "add_items" requires a non-empty "items" array`);
          await client.connect(list_name, elicitListName);
          const added = [];
          const failed = [];
          for (const entry of entries) {
            const item = typeof entry === "string" ? { name: entry } : entry;
            try {
              if (item.category && !valid_categories.includes(item.category)) {
                throw new Error(`invalid category "${item.category}"`);
              }
              const { valid, message } = await validateStoreName(client, item.store_name);
              if (!valid) throw new Error(message);
              await client.addItem(item.name, item.quantity, item.notes || null, item.category || "other", item.store_name || null);
              added.push(item.name);
            } catch (error) {
              failed.push(`${item.name}: ${error.message}`);
            }
          }
          const summary = [`Added ${added.length} of ${entries.length} items to list "${client.targetList.name}":`];
          added.forEach(n => summary.push(`  ✓ ${n}`));
          failed.forEach(f => summary.push(`  ✗ ${f}`));
          return failed.length > 0 ? errorResponse(summary.join("\n")) : textResponse(summary.join("\n"));
        }
        case "set_item_store": {
          const itemName = name || await elicitRequiredField("name", "Which item should change stores?");
          await client.connect(list_name, elicitListName);
          const resolved = await resolveItemName(client, itemName);
          const store = params.store_name?.trim();
          const { valid, message } = await validateStoreName(client, store);
          if (!valid) return errorResponse(message);
          await client.setItemStore(resolved, store || null);
          return textResponse(store ? `Assigned "${resolved}" to "${store}"` : `Cleared store for "${resolved}"`);
        }
        case "check_item": {
          let itemName = name;
          if (!itemName) itemName = await elicitRequiredField("name", "What item would you like to check off?");
          await client.connect(list_name, elicitListName);
          const resolvedCheck = await resolveItemName(client, itemName);
          await client.removeItem(resolvedCheck);
          return textResponse(`Successfully checked off "${resolvedCheck}" from list "${client.targetList.name}"`);
        }
        case "uncheck_item": {
          let itemName = name;
          if (!itemName) itemName = await elicitRequiredField("name", "What item would you like to uncheck?");
          await client.connect(list_name, elicitListName);
          const resolvedUncheck = await resolveCheckedItemName(client, itemName);
          await client.uncheckItem(resolvedUncheck);
          return textResponse(`Successfully unchecked "${resolvedUncheck}" on list "${client.targetList.name}"`);
        }
        case "delete_item": {
          let itemName = name;
          if (!itemName) itemName = await elicitRequiredField("name", "What item would you like to delete?");
          await client.connect(list_name, elicitListName);
          const resolvedDelete = await resolveItemName(client, itemName);
          const list = client.targetList;
          if (!await elicitConfirmation(`Delete "${resolvedDelete}" from "${list.name}"?`)) return textResponse("Cancelled.");
          if (client.targetList !== list) throw new Error("Active list changed. Please retry.");
          await client.deleteItem(resolvedDelete);
          return textResponse(`Successfully deleted "${resolvedDelete}" from list "${client.targetList.name}"`);
        }
        case "get_favorites": {
          await client.connect(list_name, elicitListName);
          const items = await client.getFavoriteItems(list_name);
          if (items.length === 0) return textResponse(`No favorite items for list "${client.targetList.name}".`);
          const list = items.map(i => `- ${i.name}${i.details ? ` [${i.details}]` : ''}`).join('\n');
          return textResponse(`Favorite items for "${client.targetList.name}" (${items.length}):\n${list}`);
        }
        case "get_recents": {
          await client.connect(list_name, elicitListName);
          const items = await client.getRecentItems(list_name);
          if (items.length === 0) return textResponse(`No recent items for list "${client.targetList.name}".`);
          const list = items.map(i => `- ${i.name}${i.details ? ` [${i.details}]` : ''}`).join('\n');
          return textResponse(`Recent items for "${client.targetList.name}" (${items.length}):\n${list}`);
        }
        case "create_store": {
          await client.connect(list_name, elicitListName);
          const store = await client.createStore(params.store_name);
          return textResponse('Created store ' + store.name);
        }
        case "list_stores": {
          await client.connect(list_name, elicitListName);
          const stores = client.getStores();
          if (stores.length === 0) return textResponse(`No stores found for list "${client.targetList.name}".`);
          const list = stores.map(s => `- ${s.name}`).join('\n');
          return textResponse(`Stores for "${client.targetList.name}" (${stores.length}):\n${list}`);
        }
      }
    } catch (error) {
      return errorResponse(`Shopping ${action} failed: ${error.message}`);
    }
  });
}
