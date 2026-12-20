import { guardRequests } from './rate-limit.js';
import { randomUUID as uuid } from 'node:crypto';
import FormData from 'form-data';
import AnyList from '../.anylist-client/index.js';
import { saveItems } from './shopping-items.js';
import { normalizeRecipe } from './recipe-normalizer.js';

/** A Date's local calendar day as YYYY-MM-DD. */
function localDateString(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Resolve a reference to a recipe or recipe collection: its id, or its name.
 * An exact name match wins; a case-insensitive match is used only when exactly
 * one item has it. Returns null when nothing matches. Throws, listing the
 * candidates and their ids, when the name matches more than one item.
 */
export function findByNameOrId(items, nameOrId) {
  const byId = items.find(r => r.identifier === nameOrId);
  if (byId) return byId;
  const exact = items.filter(r => r.name === nameOrId);
  const matches = exact.length > 0
    ? exact
    : items.filter(r => r.name && r.name.toLowerCase() === nameOrId.toLowerCase());
  if (matches.length === 0) return null;
  if (matches.length === 1) return matches[0];
  const candidates = matches.map(r => `"${r.name}" (id: ${r.identifier})`).join(', ');
  throw new Error(`"${nameOrId}" matches ${matches.length}: ${candidates}`);
}

class AnyListClient {
  /**
   * @param {{ username?: string, password?: string, defaultListName?: string }} [credentials]
   *   Optional credentials. Falls back to ANYLIST_USERNAME / ANYLIST_PASSWORD / ANYLIST_LIST_NAME
   *   environment variables when not provided (stdio mode).
   */
  constructor({ username, password, defaultListName } = {}) {
    this.client = null;
    this.targetList = null;
    this._username = username || null;
    this._password = password || null;
    this.defaultListName = defaultListName || process.env.ANYLIST_LIST_NAME || null;
  }

  // Calls share authentication, but selecting a list never mutates another call.
  forRequest() {
    const request = Object.create(this);
    request.targetList = null;
    request._authenticate = this._authenticate.bind(this);
    return request;
  }

  async connect(listName = null, chooseList) {
    const username = this._username || process.env.ANYLIST_USERNAME;
    const password = this._password || process.env.ANYLIST_PASSWORD;
    let targetListName = listName || this.defaultListName || process.env.ANYLIST_LIST_NAME;

    if (!username || !password) {
      const error = new Error('Missing AnyList credentials. Provide username and password.');
      throw error;
    }

    try {
      if (!this.client) await this._authenticate(username, password);
      else await this.client.getLists(true);
      if (!targetListName) {
        const lists = this.getLists();
        if (lists.length === 1) targetListName = lists[0].name;
        else if (lists.length && chooseList) targetListName = await chooseList(lists);
        else throw new Error('Specify list_name or configure a default list.');
      }
      if (this.client.lists.filter(l => l.name === targetListName).length > 1) {
        throw new Error('Multiple lists share that name. Rename one in AnyList.');
      }
      this.targetList = this.client.getListByName(targetListName);

      if (!this.targetList) {
        const error = new Error(`List "${targetListName}" not found. Available lists: ${this.getAvailableListNames().join(', ')}`);
        throw error;
      }


      return this.targetList;

    } catch (error) {
      const wrappedError = new Error(`Failed to connect to AnyList: ${error.message}`);
      throw wrappedError;
    }
  }

  /**
   * Authenticate without selecting a list, e.g. to verify credentials.
   * Throws "Failed to connect to AnyList: ..." on bad credentials.
   */
  async login() {
    const username = this._username || process.env.ANYLIST_USERNAME;
    const password = this._password || process.env.ANYLIST_PASSWORD;

    if (!username || !password) {
      throw new Error('Missing AnyList credentials. Provide username and password.');
    }
    if (this.client) return true;

    try {
      await this._authenticate(username, password);
      return true;
    } catch (error) {
      const wrappedError = new Error(`Failed to connect to AnyList: ${error.message}`);
      throw wrappedError;
    }
  }

  // Concurrent first calls share one sign-in; a second would leave its own
  // websocket open with nothing to close it.
  _authenticate(username, password) {
    if (this._closed) {
      return Promise.reject(new Error('This AnyList connection was closed; retry the request.'));
    }
    if (!this._signingIn) {
      this._signingIn = this._signIn(username, password).finally(() => {
        this._signingIn = null;
      });
    }
    return this._signingIn;
  }

  async _signIn(username, password) {
    const client = new AnyList({
      email: username,
      password,
      credentialsFile: null, userDataFile: null
    });

    // A rejected initial sync must not leave a socket reconnecting in the background.
    guardRequests(client, username);
    await client.login(false);
    await client.getLists();
    client._setupWebSocket();
    this.client = client;
  }

  getAvailableListNames() {
    if (!this.client || !this.client.lists) return [];
    return this.client.lists.map(list => list.name);
  }

  async refreshLists() {
    if (this.client) await this.client.getLists(true);
    else await this.login();
    return this.getLists();
  }

  getLists() {
    if (!this.client || !this.client.lists) return [];
    return this.client.lists.map(list => ({
      name: list.name,
      uncheckedCount: list.items ? list.items.filter(item => !item.checked).length : 0
    }));
  }

  async addItem(itemName, quantity = null, notes = null, category = "other", store = null) {
    if (!this.targetList) {
      const error = new Error('Not connected to any list. Call connect() first.');
      throw error;
    }

    try {
      // First, check if item already exists
      const matches = this.targetList.items.filter(i => i.name.trim().toLowerCase() === itemName.trim().toLowerCase());
      const active = matches.filter(i => !i.checked);
      const candidates = active.length ? active : matches;
      if (candidates.length > 1) throw new Error('Multiple matches. Use find_items and save_items with item_id.');
      const [existingItem] = candidates;

      if (existingItem) {
        const [result] = await saveItems(this, this.targetList.name, [{
          item_id: existingItem.identifier, checked: false,
          quantity: quantity ?? undefined, notes: notes ?? undefined,
          stores: store ? [store] : undefined,
          category: category === 'other' ? undefined : category
        }]);
        if (result.mismatches.length) throw new Error('Unverified fields: ' + result.mismatches.join(', '));
        return;
      } else {
        // Item doesn't exist, create new one
        const itemOptions = { name: itemName };
        if (notes !== null) {
          itemOptions.details = notes;
        }
        if (category !== "other") {
          itemOptions.categoryMatchId = category;
        }
        // Carry the quantity through creation so it lands in quantityPb.rawQuantity
        // (List.addItem encodes the item). Bare "1" is AnyList's default, so skip it.
        const rawQuantity = quantity == null ? "" : String(quantity).trim();
        if (rawQuantity !== "" && rawQuantity !== "1") {
          itemOptions.quantity = rawQuantity;
        }

        const newItem = this.client.createItem(itemOptions);
        await this.targetList.addItem(newItem);
      }

      if (store) {
        await this.setItemStore(itemName, store);
      }

    } catch (error) {
      const wrappedError = new Error(`Failed to add item "${itemName}": ${error.message}`);
      throw wrappedError;
    }
  }

  async deleteItem(itemName) {
    if (!this.targetList) {
      const error = new Error('Not connected to any list. Call connect() first.');
      throw error;
    }

    try {
      const existingItem = this.targetList.getItemByName(itemName);

      if (!existingItem) {
        const error = new Error(`Item "${itemName}" not found in list, so can't delete it`);
        throw error;
      }

      await this.targetList.removeItem(existingItem);

    } catch (error) {
      const wrappedError = new Error(`Failed to delete item "${itemName}": ${error.message}`);
      throw wrappedError;
    }
  }

  async removeItem(itemName) {
    if (!this.targetList) {
      const error = new Error('Not connected to any list. Call connect() first.');
      throw error;
    }

    try {
      // Find the item by name
      const existingItem = this.targetList.getItemByName(itemName);

      if (!existingItem) {
        const error = new Error(`Item "${itemName}" not found in list, so can't check it`);
        throw error;
      }

      // Check the item (mark as completed) instead of deleting
      if (!existingItem.checked) {
        existingItem.checked = true;
        await existingItem.save();
      }
    } catch (error) {
      const wrappedError = new Error(`Failed to remove item "${itemName}": ${error.message}`);
      throw wrappedError;
    }
  }

  async uncheckItem(itemName) {
    if (!this.targetList) {
      const error = new Error('Not connected to any list. Call connect() first.');
      throw error;
    }

    try {
      const existingItem = this.targetList.getItemByName(itemName);

      if (!existingItem) {
        const error = new Error(`Item "${itemName}" not found in list, so can't uncheck it`);
        throw error;
      }

      // Uncheck the item (mark as active again). No-op if already unchecked.
      if (existingItem.checked) {
        existingItem.checked = false;
        await existingItem.save();
      }
    } catch (error) {
      const wrappedError = new Error(`Failed to uncheck item "${itemName}": ${error.message}`);
      throw wrappedError;
    }
  }

  async getItems(includeChecked = false, includeNotes = false) {
    if (!this.targetList) {
      const error = new Error('Not connected to any list. Call connect() first.');
      throw error;
    }

    try {
      // Get all items from the list
      const items = this.targetList.items || [];

      // Filter based on checked status
      const filteredItems = includeChecked
        ? items
        : items.filter(item => !item.checked);

      // Map to a clean format
      return filteredItems.map(item => {
        const result = {
          name: item.name,
          quantity: item.quantity ?? null,
          checked: item.checked || false,
          category: item.categoryMatchId || 'other'
        };
        if (includeNotes && item.details) {
          result.note = item.details;
        }
        result.store = (this.targetList.stores || []).filter(s => item.storeIds?.includes(s.identifier))
          .map(s => s.name).join(', ') || null;
        
        return result;
      });
    } catch (error) {
      const wrappedError = new Error(`Failed to get items: ${error.message}`);
      throw wrappedError;
    }
  }

  _buildCategoryMap() {
    return Object.fromEntries((this.targetList.categoryGroups ?? [])
      .flatMap(group => group.categories.map(c => [c.identifier, c.name])));
  }

  // ===== STORES =====

  getStores() {
    if (!this.targetList) {
      throw new Error('Not connected to any list. Call connect() first.');
    }
    return this.targetList.stores || [];
  }

  async setItemStore(itemName, storeName) {
    if (!this.targetList) {
      throw new Error('Not connected to any list. Call connect() first.');
    }
    const item = this.targetList.getItemByName(itemName);
    if (!item) {
      throw new Error(`Item "${itemName}" not found in list`);
    }
    let storeIds = [];
    if (storeName) {
      const store = this.getStores().find(s => s.name.toLowerCase() === storeName.toLowerCase());
      if (!store) {
        const available = (this.targetList.stores || []).map(s => s.name).join(', ') || 'none';
        throw new Error(`Store "${storeName}" not found. Available stores: ${available}`);
      }
      storeIds = [store.identifier];
    }
    await item.setStores(storeIds);
  }

  async createStore(storeName) {
    const name = storeName?.trim();
    const list = this.targetList;
    const stores = this.getStores();
    if (!name || stores.some(s => s.name.trim().toLowerCase() === name.toLowerCase())) {
      throw new Error('Provide a unique store name.');
    }
    const id = uuid();
    const op = new this.client.protobuf.PBListOperation({
      metadata: { operationId: uuid(), handlerId: 'new-store', userId: this.client.uid, operationClass: 1 },
      listId: list.identifier,
      updatedStore: { identifier: id, listId: list.identifier, name,
        sortIndex: stores.reduce((max, s) => Math.max(max, s.sortIndex ?? -1), -1) + 1 }
    });
    await list._postCategoryOps([op]);
    const fresh = await this.connect(list.name);
    const saved = fresh.stores.find(s => s.identifier === id);
    if (fresh.identifier !== list.identifier || saved?.name !== name) throw new Error('Store creation unverified.');
    return saved;
  }

  // ===== RECIPES =====

  async ingredientLines(search, since) {
    const recipes = await this.client.getRecipes(true);
    const rows = [];
    for (const r of recipes) {
      if (since && !((r.creationTimestamp || r.timestamp) * 1000 >= Date.parse(since))) continue;
      r.ingredients.forEach((line, index) => {
        const item = line.toJSON();
        if (!search || [item.name, item.rawIngredient, item.note].some(v => v?.toLowerCase().includes(search.toLowerCase()))) {
          rows.push({ recipe_id: r.identifier, recipe_name: r.name, index, ...item });
        }
      });
    }
    return rows;
  }

  async editIngredientLines(changes) {
    const groups = new Map();
    for (const change of changes) {
      if (!groups.has(change.recipe_id)) groups.set(change.recipe_id, []);
      groups.get(change.recipe_id).push(change);
    }
    const saved = [];
    for (const [id, edits] of groups) {
      try {
        await this.updateRecipe(id, { lineEdits: edits });
        saved.push(id);
      } catch (error) {
        throw new Error('Saved recipe IDs: ' + JSON.stringify(saved) + '. Stopped at ' + id + ': ' + error.message);
      }
    }
    return saved;
  }

  async auditRecipes(name, rules, audit) {
    const recipes = await this.client.getRecipes(true);
    const targets = name ? [findByNameOrId(recipes, name)] : recipes;
    if (!targets[0] && name) throw new Error('Recipe not found.');
    return targets.map(recipe => ({
      name: recipe.name, id: recipe.identifier, issues: audit(recipe, rules)
    })).filter(r => r.issues.length);
  }

  async getRecipes(searchQuery = null) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      // User-facing read — force a real fetch so changes made outside this
      // server process (the AnyList app, another session) are reflected.
      const recipes = await this.client.getRecipes(true);
      let results = recipes.map(r => ({
        identifier: r.identifier,
        name: r.name,
        note: r.note || null,
        sourceName: r.sourceName || null,
        sourceUrl: r.sourceUrl || null,
        rating: r.rating || null,
        prepTime: r.prepTime || null,
        cookTime: r.cookTime || null,
        servings: r.servings || null,
        ingredientCount: r.ingredients ? r.ingredients.length : 0,
        stepCount: r.preparationSteps ? r.preparationSteps.length : 0,
      }));
      if (searchQuery) {
        const q = searchQuery.toLowerCase();
        results = results.filter(r => r.name && r.name.toLowerCase().includes(q));
      }
      return results;
    } catch (error) {
      throw new Error(`Failed to get recipes: ${error.message}`);
    }
  }

  async getRecipeDetails(recipeName) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      // User-facing read — force a real fetch, same reasoning as getRecipes().
      const recipes = await this.client.getRecipes(true);
      const recipe = findByNameOrId(recipes, recipeName);
      if (!recipe) {
        throw new Error(`Recipe "${recipeName}" not found`);
      }
      return {
        identifier: recipe.identifier,
        name: recipe.name,
        note: recipe.note || null,
        sourceName: recipe.sourceName || null,
        sourceUrl: recipe.sourceUrl || null,
        rating: recipe.rating || null,
        prepTime: recipe.prepTime || null,
        cookTime: recipe.cookTime || null,
        servings: recipe.servings || null,
        nutritionalInfo: recipe.nutritionalInfo || null,
        createdAt: recipe.creationTimestamp
          ? new Date(recipe.creationTimestamp * 1000).toISOString()
          : (recipe.timestamp ? new Date(recipe.timestamp * 1000).toISOString() : null),
        ingredients: recipe.ingredients ? recipe.ingredients.map(i => ({
          rawIngredient: i.rawIngredient || null,
          name: i.name || null,
          quantity: i.quantity || null,
          note: i.note || null,
          isHeading: Boolean(i.isHeading),
        })) : [],
        photoUrls: recipe.photoUrls || [],
        photoIds: recipe.photoIds || [],
        preparationSteps: recipe.preparationSteps || [],
      };
    } catch (error) {
      throw new Error(`Failed to get recipe details: ${error.message}`);
    }
  }

  async importRecipeFromUrl(url) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }

    // Try AnyList's native web import first
    let nativeError = null;
    try {
      const result = await this.client.client.post('data/recipes/web-import?url=' + encodeURIComponent(url));
      const decoded = this.client.protobuf.PBRecipeWebImportResponse.decode(result.body);

      if (decoded.statusCode === 0 && decoded.recipe) {
        // Native import succeeded
        const recipe = await this.client.createRecipe({
          name: decoded.recipe.name,
          note: decoded.recipe.note || null,
          sourceName: decoded.recipe.sourceName || null,
          sourceUrl: decoded.recipe.sourceUrl || url,
          prepTime: decoded.recipe.prepTime || null,
          cookTime: decoded.recipe.cookTime || null,
          servings: decoded.recipe.servings || null,
          nutritionalInfo: decoded.recipe.nutritionalInfo || null,
          rating: decoded.recipe.rating || null,
          ingredients: decoded.recipe.ingredients || [],
          preparationSteps: decoded.recipe.preparationSteps || [],
          photoIds: decoded.recipe.photoIds || [],
          photoUrls: decoded.recipe.photoUrls || [],
        });
        recipe.isNewRecipeFromWebImport = true;
        recipe.creationTimestamp = Date.now() / 1000;
        await recipe.save();

        return {
          name: recipe.name,
          identifier: recipe.identifier,
          ingredientCount: decoded.recipe.ingredients?.length || 0,
          stepCount: decoded.recipe.preparationSteps?.length || 0,
          source: decoded.recipe.sourceName || null,
          sourceUrl: decoded.recipe.sourceUrl || url,
          isPremiumUser: decoded.isPremiumUser,
          freeImportsRemaining: decoded.freeRecipeImportsRemainingCount,
          method: 'native',
        };
      }
      nativeError = decoded.siteSpecificHelpText || 'Native import returned no recipe';
    } catch (error) {
      nativeError = error.message;
    }

    // Fallback: use normalizer
    try {
      const normalized = await normalizeRecipe({ url });
      const created = await this.createRecipe({
        name: normalized.name,
        ingredients: normalized.ingredients,
        preparationSteps: normalized.preparationSteps,
        note: normalized.note,
        sourceName: normalized.sourceName,
        sourceUrl: normalized.sourceUrl || url,
        prepTime: normalized.prepTime,
        cookTime: normalized.cookTime,
        servings: normalized.servings,
      });

      return {
        name: created.name,
        identifier: created.identifier,
        ingredientCount: normalized.ingredients.length,
        stepCount: normalized.preparationSteps.length,
        source: normalized.sourceName || null,
        sourceUrl: normalized.sourceUrl || url,
        method: 'normalizer',
      };
    } catch (fallbackError) {
      throw new Error(`Failed to import recipe from URL: native import failed (${nativeError}), normalizer also failed (${fallbackError.message})`);
    }
  }

  async createRecipe({ name, ingredients = [], preparationSteps = [], note = null, sourceName = null, sourceUrl = null, prepTime = null, cookTime = null, servings = null, photoUrls = [], nutritionalInfo = null }) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      const nowSecs = Date.now() / 1000;
      const recipeObj = { name, creationTimestamp: nowSecs };
      if (note) recipeObj.note = note;
      if (sourceName) recipeObj.sourceName = sourceName;
      if (sourceUrl) recipeObj.sourceUrl = sourceUrl;
      if (prepTime) recipeObj.prepTime = prepTime;
      if (cookTime) recipeObj.cookTime = cookTime;
      if (servings) recipeObj.servings = servings;
      if (photoUrls.length > 0) recipeObj.photoUrls = photoUrls;
      if (nutritionalInfo) recipeObj.nutritionalInfo = nutritionalInfo;
      if (preparationSteps.length > 0) recipeObj.preparationSteps = preparationSteps;
      if (ingredients.length > 0) {
        recipeObj.ingredients = ingredients.map(i => ({
          rawIngredient: typeof i === 'string' ? i : i.rawIngredient || `${i.quantity || ''} ${i.name || ''}`.trim(),
          name: typeof i === 'string' ? i : (i.name || i.rawIngredient || null),
          quantity: typeof i === 'string' ? null : i.quantity || null,
          note: typeof i === 'string' ? null : i.note || null,
          isHeading: typeof i === 'string' ? false : Boolean(i.isHeading),
        }));
      }
      const recipe = await this.client.createRecipe(recipeObj);
      await recipe.save();
      return { identifier: recipe.identifier, name: recipe.name };
    } catch (error) {
      throw new Error(`Failed to create recipe: ${error.message}`);
    }
  }

  /**
   * Partially update an existing recipe in place.
   *
   * Only the fields present in `fields` are changed; every other field
   * (identifier, note, photos, rating, timestamps, and any field not passed)
   * is carried over from the existing recipe. This is a real in-place update
   * (`save-recipe` on the same identifier), NOT a delete + recreate, so recipe
   * collection membership and meal-plan links that reference the recipe id
   * survive untouched.
   *
   * `ingredients` and `preparationSteps`, when provided, REPLACE the existing
   * array wholesale — they are not merged item-by-item.
   *
   * @param {string} recipeName - name identifying the recipe to update
   * @param {object} fields - subset of { name, note, sourceName, sourceUrl,
   *   prepTime, cookTime, servings, ingredients, preparationSteps }; keys with an
   *   `undefined` value are ignored. `name` renames the recipe in place.
   */
  async updateRecipe(recipeName, fields = {}) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      const recipes = await this.client.getRecipes(true);
      const existing = findByNameOrId(recipes, recipeName);
      if (!existing) {
        throw new Error(`Recipe "${recipeName}" not found`);
      }
      if (fields.name !== undefined && fields.name !== existing.name && recipes.some(r => r !== existing && r.name && r.name.toLowerCase() === fields.name.toLowerCase())) {
        throw new Error(`Cannot rename to "${fields.name}": a recipe with that name already exists.`);
      }

      // Start from every existing field so nothing is lost on save, then
      // override only the provided fields. Existing ingredients are serialized
      // via toJSON() to preserve their identifiers and headings.
      const merged = {
        identifier: existing.identifier,
        name: existing.name,
        note: existing.note,
        sourceName: existing.sourceName,
        sourceUrl: existing.sourceUrl,
        prepTime: existing.prepTime,
        cookTime: existing.cookTime,
        servings: existing.servings,
        rating: existing.rating,
        nutritionalInfo: existing.nutritionalInfo,
        scaleFactor: existing.scaleFactor,
        paprikaIdentifier: existing.paprikaIdentifier,
        creationTimestamp: existing.creationTimestamp,
        photoIds: existing.photoIds,
        photoUrls: existing.photoUrls,
        preparationSteps: existing.preparationSteps,
        ingredients: existing.ingredients.map(i => i.toJSON()),
      };

      for (const key of ['name', 'note', 'sourceName', 'sourceUrl', 'prepTime', 'cookTime', 'servings', 'preparationSteps', 'photoUrls', 'nutritionalInfo']) {
        if (fields[key] !== undefined) merged[key] = fields[key];
      }
      if (fields.ingredients !== undefined) {
        merged.ingredients = fields.ingredients.map(i => ({
          rawIngredient: typeof i === 'string' ? i : i.rawIngredient || `${i.quantity || ''} ${i.name || ''}`.trim(),
          name: typeof i === 'string' ? i : (i.name || i.rawIngredient || null),
          quantity: typeof i === 'string' ? null : i.quantity || null,
          note: typeof i === 'string' ? null : i.note || null,
          isHeading: typeof i === 'string' ? false : Boolean(i.isHeading),
        }));
      }

      if (fields.lineEdits) {
        if (existing.identifier !== recipeName) throw new Error('Use a recipe ID.');
        const used = new Set();
        for (const change of fields.lineEdits) {
          const line = merged.ingredients[change.index];
          if (!line || (line.rawIngredient ?? '') !== change.match || used.has(change.index)) {
            throw new Error('Repeated or stale line. Run list_ingredients again.');
          }
          used.add(change.index);
          for (const key of ['quantity', 'name', 'note', 'isHeading']) {
            if (change[key] !== undefined) line[key] = change[key];
          }
          line.rawIngredient = change.text ?? [line.quantity, line.name, line.note].filter(Boolean).join(' ');
          if (!line.rawIngredient.trim()) throw new Error('Empty ingredient.');
        }
      }
      const recipe = await this.client.createRecipe(merged);
      await recipe.save();
      return { identifier: recipe.identifier, name: recipe.name };
    } catch (error) {
      throw new Error(`Failed to update recipe: ${error.message}`);
    }
  }

  async deleteRecipe(recipeName) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      const recipes = await this.client.getRecipes(true);
      const recipe = findByNameOrId(recipes, recipeName);
      if (!recipe) {
        throw new Error(`Recipe "${recipeName}" not found`);
      }
      await recipe.delete();
    } catch (error) {
      throw new Error(`Failed to delete recipe: ${error.message}`);
    }
  }

  // ===== MEAL PLANNING =====

  async getMealPlanEvents() {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      // User-facing read — force a real fetch, same reasoning as getRecipes().
      const events = await this.client.getMealPlanningCalendarEvents(true);
      return events.map(e => ({
        identifier: e.identifier,
        date: e.date instanceof Date ? e.date.toISOString().slice(0, 10) : String(e.date),
        title: e.title || null,
        details: e.details || null,
        labelName: e.label ? e.label.name : null,
        labelColor: e.label ? e.label.hexColor : null,
        recipeName: e.recipe ? e.recipe.name : null,
        recipeId: e.recipeId || null,
      }));
    } catch (error) {
      throw new Error(`Failed to get meal plan events: ${error.message}`);
    }
  }

  async getMealPlanLabels() {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      // User-facing read — force a real fetch, same reasoning as getRecipes().
      await this.client.getMealPlanningCalendarEvents(true);
      return (this.client.mealPlanningCalendarEventLabels || []).map(l => ({
        identifier: l.identifier,
        name: l.name,
        hexColor: l.hexColor,
        sortIndex: l.sortIndex,
      }));
    } catch (error) {
      throw new Error(`Failed to get meal plan labels: ${error.message}`);
    }
  }

  async createMealPlanEvent({ date, title = null, recipeId = null, labelId = null, details = null }) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      const eventObj = { date: new Date(`${date}T12:00:00`) };
      // Date parsing rolls 2026-02-30 over to March; only a round trip shows it.
      if (Number.isNaN(eventObj.date.getTime()) || localDateString(eventObj.date) !== date) {
        throw new Error(`Invalid date "${date}"; use YYYY-MM-DD`);
      }
      if (title) eventObj.title = title;
      if (recipeId) eventObj.recipeId = recipeId;
      if (labelId) eventObj.labelId = labelId;
      if (details) eventObj.details = details;
      const event = await this.client.createEvent(eventObj);
      await event.save();
      return { identifier: event.identifier, date: date };
    } catch (error) {
      throw new Error(`Failed to create meal plan event: ${error.message}`);
    }
  }

  // AnyList can acknowledge set-event-details without applying the edit.
  async updateMealPlanEvent(eventId, changes, confirm) {
    const events = await this.client.getMealPlanningCalendarEvents(true);
    const old = events.find(e => e.identifier === eventId);
    if (!old) throw new Error('Meal event not found.');
    const date = changes.date ?? old.date.toISOString().slice(0, 10);
    const fields = ['title', 'recipeId', 'labelId', 'details', 'recipeScaleFactor'];
    const copy = { date: new Date(date + 'T12:00:00') };
    if (localDateString(copy.date) !== date) throw new Error('Invalid date. Use YYYY-MM-DD.');
    for (const key of fields) copy[key] = changes[key] === undefined ? old[key] : changes[key] || null;
    if (!copy.title && !copy.recipeId) throw new Error('Provide a title or linked recipe.');
    if (date === old.date.toISOString().slice(0, 10) && fields.every(k => copy[k] === old[k])) {
      throw new Error('No event changes supplied.');
    }
    if (!await confirm('Replace meal event ' + eventId + ' with a new event on ' + date + ' and delete the original?')) return 'Cancelled.';
    const next = await this.client.createEvent(copy);
    await next.save();
    try {
      const current = await this.client.getMealPlanningCalendarEvents(true);
      const saved = current.find(e => e.identifier === next.identifier);
      const original = current.find(e => e.identifier === eventId);
      const same = (a, b) => fields.every(k => (a[k] ?? '') === (b[k] ?? ''));
      if (!saved || saved.date.toISOString().slice(0, 10) !== date || !same(saved, copy) ||
          !original || !same(old, original) || original.date.getTime() !== old.date.getTime()) {
        throw new Error('Replacement unverified or original changed.');
      }
      await original.delete();
    } catch (error) {
      throw new Error('Check both events before retrying (' + eventId + ', ' + next.identifier + '): ' + error.message);
    }
    return 'Replaced event ' + eventId + ' with ' + next.identifier;
  }

  async deleteMealPlanEvent(eventId) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      const events = await this.client.getMealPlanningCalendarEvents(true);
      const event = events.find(e => e.identifier === eventId);
      if (!event) {
        throw new Error(`Meal plan event "${eventId}" not found`);
      }
      await event.delete();
    } catch (error) {
      throw new Error(`Failed to delete meal plan event: ${error.message}`);
    }
  }

  // ===== FAVORITES & RECENTS =====

  async getFavoriteItems(listName) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      if (!this.targetList || this.targetList.name !== listName) await this.connect(listName);
      const favList = this.client.getFavoriteItemsByListId(this.targetList.identifier);
      if (!favList || !favList.items) {
        return [];
      }
      return favList.items.map(i => ({
        name: i.name,
        details: i.details || null,
      }));
    } catch (error) {
      throw new Error(`Failed to get favorite items: ${error.message}`);
    }
  }

  async getRecentItems(listName) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      if (!this.targetList || this.targetList.name !== listName) await this.connect(listName);
      const items = this.client.getRecentItemsByListId(this.targetList.identifier);
      if (!items) {
        return [];
      }
      return items.map(i => ({
        name: i.name,
        details: i.details || null,
      }));
    } catch (error) {
      throw new Error(`Failed to get recent items: ${error.message}`);
    }
  }

  // ===== RECIPE COLLECTIONS =====

  async getRecipeCollections() {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      // User-facing read — force a real fetch. Both getRecipeCollections()
      // and getRecipes() draw from the same data/user-data/get response, so
      // invalidate the recipe cache rather than force-fetching it a second
      // time: it re-derives from the blob this call just fetched, for free,
      // instead of a stale array left over from an earlier, unrelated call.
      const collections = await this.client.getRecipeCollections(true);
      this.client.recipes = null;
      const recipes = await this.client.getRecipes(false);
      return collections.map(c => ({
        identifier: c.identifier,
        name: c.name,
        recipeCount: c.recipeIds ? c.recipeIds.length : 0,
        recipeNames: (c.recipeIds || []).map(id => {
          const r = recipes.find(r => r.identifier === id);
          return r ? r.name : id;
        }),
      }));
    } catch (error) {
      throw new Error(`Failed to get recipe collections: ${error.message}`);
    }
  }

  async createRecipeCollection(name, recipeNames = []) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      const recipeIds = [];
      if (recipeNames.length > 0) {
        const recipes = await this.client.getRecipes(true);
        for (const rName of recipeNames) {
          const r = findByNameOrId(recipes, rName);
          if (!r) throw new Error('Recipe not found: ' + rName);
          if (!recipeIds.includes(r.identifier)) recipeIds.push(r.identifier);
        }
      }
      const collection = await this.client.createRecipeCollection({ name, recipeIds });
      await collection.save();
      return { identifier: collection.identifier, name: collection.name };
    } catch (error) {
      throw new Error(`Failed to create recipe collection: ${error.message}`);
    }
  }

  async _changeRecipeCollection(mode, collectionName, recipeNames) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    const verb = mode === 'add' ? 'add recipes to' : 'remove recipes from';
    try {
      // One fetch for both: getRecipes() re-derives from the response
      // getRecipeCollections(true) just fetched, as in getRecipeCollections().
      const collections = await this.client.getRecipeCollections(true);
      this.client.recipes = null;
      const recipes = await this.client.getRecipes();
      const collection = findByNameOrId(collections, collectionName);
      if (!collection) throw new Error(`Recipe collection "${collectionName}" not found`);

      const inCollection = new Set(collection.recipeIds);
      const changed = [];
      const unchanged = [];
      const notFound = [];
      const ids = [];
      for (const rName of recipeNames) {
        const r = findByNameOrId(recipes, rName);
        if (!r) { notFound.push(rName); continue; }
        const isIn = inCollection.has(r.identifier);
        if ((mode === 'add') === isIn || ids.includes(r.identifier)) { unchanged.push(r.name); continue; }
        ids.push(r.identifier);
        changed.push(r.name);
      }

      if (ids.length > 0) {
        const pb = this.client.protobuf;
        const handlerId = mode === 'add' ? 'add-recipes-to-collection' : 'remove-recipes-from-collection';
        const operations = ids.map(id => {
          const op = new pb.PBRecipeOperation();
          op.setMetadata({ operationId: uuid(), handlerId, userId: this.client.uid });
          op.setRecipeDataId(this.client.recipeDataId);
          op.setRecipeCollection(new pb.PBRecipeCollection({
            identifier: collection.identifier,
            timestamp: collection.timestamp,
            name: collection.name,
            recipeIds: [id],
            collectionSettings: collection.collectionSettings,
          }));
          return op;
        });
        const ops = new pb.PBRecipeOperationList();
        ops.setOperations(operations);
        const form = new FormData();
        form.append('operations', ops.toBuffer());
        await this.client.client.post('data/user-recipe-data/update', { body: form });
        collection.recipeIds = mode === 'add'
          ? [...collection.recipeIds, ...ids]
          : collection.recipeIds.filter(id => !ids.includes(id));
      }
      return { name: collection.name, changed, unchanged, notFound };
    } catch (error) {
      throw new Error(`Failed to ${verb} collection: ${error.message}`);
    }
  }

  async addRecipesToCollection(collectionName, recipeNames) {
    return this._changeRecipeCollection('add', collectionName, recipeNames);
  }

  async removeRecipesFromCollection(collectionName, recipeNames) {
    return this._changeRecipeCollection('remove', collectionName, recipeNames);
  }

  async deleteRecipeCollection(name) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      const collections = await this.client.getRecipeCollections(true);
      this.client.recipes = null;
      const collection = findByNameOrId(collections, name);
      if (!collection) throw new Error(`Recipe collection "${name}" not found`);
      await collection.delete();
    } catch (error) {
      throw new Error(`Failed to delete recipe collection: ${error.message}`);
    }
  }

  async close() {
    this._closed = true;
    // A sign-in still in progress would open a websocket after this returns.
    await this._signingIn?.catch(() => {});
    if (this.client) {
      try {
        await this.client.teardown();
      } catch (error) {
        const wrappedError = new Error(`Error during disconnect: ${error.message}`);
        throw wrappedError;
      }
    }
  }

  async disconnect() {
    await this.close();
    this.client = null;
    this.targetList = null;
  }
}

export default AnyListClient;
