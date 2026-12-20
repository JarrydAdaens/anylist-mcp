# Tool Reference

Use `find_items` and `save_items` for detailed grocery edits. The original `shopping` tool still handles list management, favorites, recents and deletion.

## Profiles

The default `full` profile exposes eight tools. Account contents and AnyList session tokens stay in memory in the client. HTTP onboarding still saves its configured credentials in the server database. A rate limit pauses requests for that account in the current server process. The pause ends on restart, so respect the reported wait time even when restarting.

For a dedicated automation server, set `ANYLIST_PROFILE` before startup. Both restricted profiles use the configured default list and reject a missing default.

| Profile | Only available tool | Arguments |
| --- | --- | --- |
| `list-reader` | `read_groceries` | `{}` returns active items including notes |
| `list-adder` | `add_groceries` | `{"names":["Milk","Bread"]}` adds or reactivates up to 50 names |

With `full`, setting `STYLE_GUIDE_FILE` adds the read-only `style_guide` tool. The file is visible to every connected user. For Docker, mount a non-sensitive guide read-only and set the variable to its path inside the container. See [the example guide](../style-guide.example.md).

## `find_items`

Search the configured list or specify `list_name`. The result includes available stores, categories and stable item IDs. Each search term matches a substring of a name, barcode or description. Checked-off items are included by default.

```json
{ "name": "find_items", "arguments": { "queries": ["milk", "flour", "salsa"] } }
```

Omit `queries` to browse. Use `include_checked: false` to see active items only. Use `item_ids` for exact lookups. Pages default to 40 rows and accept a `limit` up to 100. Pass `next_offset` as `offset` until it returns null.

## `save_items`

Send 1–100 edits with an optional `list_name`. Search first for equivalent names. Prefer an existing active entry, then reactivate a checked-off entry by ID. Supply either `item_id` or an exact case-insensitive `name`. Name selection prefers an active match and rejects ties. Missing IDs always fail. A missing name creates an entry only with explicit `create_if_missing: true`.

```json
{
  "name": "save_items",
  "arguments": {
    "items": [
      { "item_id": "milk-id", "checked": false, "quantity": 2, "package_size": "3 L" },
      { "item_id": "salsa-id", "quantity": 2, "notes": "Mild" },
      { "item_id": "bars-id", "stores": ["Market", "Shop"], "prices": [{"store": "Shop", "amount": 4.5}] },
      { "name": "Plain flour", "create_if_missing": true, "checked": false, "quantity": 1, "package_size": "1 kg", "category": "cooking-and-baking" }
    ]
  }
}
```

Omitted fields stay unchanged. Set `checked` to false to reactivate or true to check off. Use `new_name` to rename, `category` for a system category or `category_id` for a list category. Use `notes` for brand or type. Send `barcode` as digits in a string to preserve leading zeros. Empty strings clear notes and barcodes. Null clears quantity or package size.

`stores` replaces all assignments. Include existing stores you want to keep. An empty array clears them. Prices change independently for each supplied store. Omit the store for a general price. Send a numeric `amount` and optional `details`, or a null amount to remove that price.

The server validates the batch before sending it, then reads back the affected items. A nonempty `mismatches` array identifies fields that failed verification. A write failure can leave partial changes. Search again before retrying.

## Basic list example

```json
{ "name": "shopping", "arguments": { "action": "add_item", "name": "Milk", "quantity": 2 } }
```

---

## `health_check`

Tests the connection to AnyList and verifies access to the target list.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `list_name` | string | No | List to test (defaults to configured default) |

---

## `categories`

Use `list_categories` to see category and group identifiers and associated stores. Select a group with `group_id` or `store_name`. Supply `list_name` to override the default list.

| Action | Required arguments |
| --- | --- |
| `create_category` | `category_name` and a group when several are available |
| `rename_category` | `category_name`, `new_name` |
| `set_item_category` | `category_name`, `item_id` from `find_items` |
| `remember_category` | `category_name`, `item_name` to classify future additions when allowed by list preferences |

Delete categories in the AnyList app. If a change is unverified, read back the list before retrying.

## `shopping`

Manage shopping lists and items. `list_items` returns both text and structured content. With no configured default, shopping actions select the sole list or request a choice.

- Use `create_list` with `list_name`, even on an empty account.
- Use `rename_list` with `list_name` and `new_name`.
- Use `delete_list` with the explicit `list_name`. It requires interactive confirmation and a verified parent folder.
- Use `create_store` with `store_name`. For `add_item`, use `category_name` and optional `group_id` for a custom category.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `action` | enum | Yes | See actions below |
| `list_name` | string | No | Target list (defaults to configured default) |
| `name` | string | For item actions | Item name |
| `quantity` | number | No | Item quantity (add_item only, default 1) |
| `notes` | string | No | Item notes (add_item only) |
| `include_checked` | boolean | No | Include checked-off items (list_items only) |
| `include_notes` | boolean | No | Include item notes in output (list_items only) |
| `store_name` | string | No | Assign a single store. Use `save_items` for multiple stores. |
| `category` | string | No | Category for item (add_item only) |

**Actions:**

```json
// List all shopping lists with item counts
{ "name": "shopping", "arguments": { "action": "list_lists" } }

// List items on a list, grouped by category
{ "name": "shopping", "arguments": { "action": "list_items", "list_name": "Costco", "include_notes": true } }

// Add an item
{ "name": "shopping", "arguments": { "action": "add_item", "name": "Eggs", "quantity": 2, "notes": "organic", "store_name": "Costco"} }

// Check off an item (supports partial name matching)
{ "name": "shopping", "arguments": { "action": "check_item", "name": "Eggs" } }

// Uncheck a checked-off item (supports partial matching against checked items)
{ "name": "shopping", "arguments": { "action": "uncheck_item", "name": "Eggs" } }

// Delete an item permanently
{ "name": "shopping", "arguments": { "action": "delete_item", "name": "Eggs" } }

// Get favorite items for a list
{ "name": "shopping", "arguments": { "action": "get_favorites" } }

// Get recently added items for a list
{ "name": "shopping", "arguments": { "action": "get_recents" } }

// Set store for an item
{ "name": "shopping", "arguments": { "action": "set_item_store", "name": "Milk", "store_name": "Costco" } }

// Set category for an item
```

---

## `recipes`

Manage AnyList recipes, including URL import and text parsing. Existing recipes and collections accept IDs or exact names. An ambiguous case-insensitive lookup fails.

- `audit` checks formatting and duplicate ingredients using optional guide rules. Pass `name` to narrow the report.
- `list_ingredients` returns indexed ingredient rows. Filter by `search` and optional `since` in YYYY-MM-DD format.
- `update_ingredients` takes up to 100 changes. Copy the recipe ID, zero-based index and exact `rawIngredient` text from a current result. Use an empty match for a missing raw line. Supply `text` to control the displayed text or let the tool rebuild it from the updated fields. Each recipe saves separately. Check completed IDs before retrying a partial batch.

```json
{"action":"update_ingredients","changes":[{"recipe_id":"example","index":2,"match":"1 tsp salt","quantity":"2 tsp","text":"2 tsp salt"}]}
```

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `action` | enum | Yes | See actions below |
| `name` | string | For most actions | Recipe name |
| `new_name` | string | No | Rename the recipe (update only) |
| `search` | string | No | Filter recipes by name (list only) |
| `ingredients` | array | No | `[{ name, quantity?, note?, heading? }]` in order (create, update — replaces list on update). `note` is optional per ingredient; `heading: true` makes the entry a section heading (omit `quantity`) |
| `steps` | string[] | No | Preparation steps (create, update — replaces list on update). A step that is only `# Sauce` is an unnumbered section heading; `**bold**` and `_italic_` render; a multi-line step is one entry with `\n\n` between its lines. Don't send the web editor's leading `>`: it is stored as a literal character |
| `note` | string | No | Recipe notes (create, update) |
| `source_name` | string | No | Source attribution (create, update) |
| `source_url` | string | No | Source URL (create, update) |
| `prep_time` | number | No | Prep time in minutes (create, update) |
| `cook_time` | number | No | Cook time in minutes (create, update) |
| `servings` | string | No | e.g. `"4"` or `"4-6"` (create, update) |
| `nutrition` | string | No | Nutrition facts as plain text (create, update — `""` clears it) |
| `photo_url` | string | No | Recipe photo URL (create, update). AnyList shows the image in its apps. On update it replaces the photo link (`""` clears it); photos already stored in AnyList are kept |
| `url` | string | For import/normalize | URL to fetch recipe from |
| `text` | string | For normalize | Raw recipe text to parse |
| `save` | boolean | No | Save normalized result to AnyList (normalize only) |

**Actions:**

```json
// Browse all recipes (summaries: name, rating, times, servings)
{ "name": "recipes", "arguments": { "action": "list" } }

// Search recipes
{ "name": "recipes", "arguments": { "action": "list", "search": "chicken" } }

// Get full details — ingredients and steps
{ "name": "recipes", "arguments": { "action": "get", "name": "Chicken Tikka Masala" } }

// Create a recipe
{ "name": "recipes", "arguments": {
    "action": "create",
    "name": "Simple Pasta",
    "ingredients": [
      { "name": "spaghetti", "quantity": "1 lb" },
      { "name": "garlic cloves", "quantity": "2" },
      { "name": "olive oil", "quantity": "1/4 cup" }
    ],
    "steps": ["Boil pasta", "Sauté garlic in oil", "Toss together"],
    "servings": "4"
} }

// Partially update a recipe — only the fields you pass change; the rest
// (identifier, note, photos, collection membership, meal-plan links) are kept.
// ingredients and steps, when provided, replace the whole array.
{ "name": "recipes", "arguments": { "action": "update", "name": "Simple Pasta", "servings": "6", "note": "Doubled the garlic" } }

// Rename a recipe in place (fails if another recipe already has the new name)
{ "name": "recipes", "arguments": { "action": "update", "name": "Simple Pasta", "new_name": "Garlic Pasta" } }

// Delete a recipe
{ "name": "recipes", "arguments": { "action": "delete", "name": "Simple Pasta" } }

// Import a recipe from a website URL
{ "name": "recipes", "arguments": { "action": "import_url", "url": "https://..." } }

// Parse and preview a recipe without saving (set save=true to also save)
{ "name": "recipes", "arguments": { "action": "normalize", "url": "https://..." } }
{ "name": "recipes", "arguments": { "action": "normalize", "text": "Pasta\n\n1 lb spaghetti\n\n1. Boil pasta", "save": true } }
```

---

## `meal_plan`

Manage the AnyList meal planning calendar. Use `update_event` with `event_id` and changed fields. After confirmation, it creates a replacement, verifies the saved fields and checks the original for concurrent edits before deleting it. Keep the returned new ID. If verification fails, inspect both events before retrying.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `action` | enum | Yes | See actions below |
| `date` | string | For create | Date in `YYYY-MM-DD` format |
| `title` | string | No | Event title (use this or `recipe_id`) |
| `recipe_id` | string | No | Link an existing recipe by ID |
| `label_id` | string | No | Meal type label ID (get from `list_labels`) |
| `details` | string | No | Additional notes |
| `event_id` | string | For update or delete | Existing event ID |

**Actions:**

```json
// View all meal plan events, sorted by date
{ "name": "meal_plan", "arguments": { "action": "list_events" } }

// Get available labels (Breakfast, Lunch, Dinner, etc.) with their IDs
{ "name": "meal_plan", "arguments": { "action": "list_labels" } }

// Schedule a meal
{ "name": "meal_plan", "arguments": {
    "action": "create_event",
    "date": "2025-02-15",
    "title": "Pizza Night",
    "label_id": "<id from list_labels>"
} }

// Delete an event
{ "name": "meal_plan", "arguments": { "action": "delete_event", "event_id": "<id>" } }
```

---

## `recipe_collections`

Organize recipes into named collections.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `action` | enum | Yes | `list`, `create`, `add_recipes`, `remove_recipes`, or `delete` |
| `name` | string | For create, add_recipes, remove_recipes, delete | Collection name |
| `recipe_names` | string[] | For add_recipes, remove_recipes | Recipes to include on creation, or to add or remove |

**Actions:**

```json
// List all collections
{ "name": "recipe_collections", "arguments": { "action": "list" } }

// Create a collection
{ "name": "recipe_collections", "arguments": {
    "action": "create",
    "name": "Weeknight Dinners",
    "recipe_names": ["Simple Pasta", "Chicken Tikka Masala"]
} }

// Add recipes to an existing collection (recipes already in it are skipped)
{ "name": "recipe_collections", "arguments": {
    "action": "add_recipes",
    "name": "Weeknight Dinners",
    "recipe_names": ["Sheet Pan Gnocchi"]
} }

// Remove recipes from a collection (the recipes themselves are kept)
{ "name": "recipe_collections", "arguments": {
    "action": "remove_recipes",
    "name": "Weeknight Dinners",
    "recipe_names": ["Simple Pasta"]
} }
```

---

## Typical multi-step interaction

1. **Browse recipes** — `recipes` → `list`
2. **Get details** — `recipes` → `get` with `name`
3. **Plan the meal** — `meal_plan` → `create_event` with date and title
4. **Add ingredients** — `shopping` → `add_item` for each ingredient
