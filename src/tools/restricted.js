import { z } from 'zod';
import { errorResponse, textResponse } from './helpers.js';

// Register only the permitted operation. No unrestricted handlers or list
// selectors are exposed to an automation using this server.
export function registerRestricted(server, getClient, profile) {
  if (!['list-reader', 'list-adder'].includes(profile)) throw new Error('Unknown ANYLIST_PROFILE.');
  const read = profile === 'list-reader';
  server.registerTool(read ? 'read_groceries' : 'add_groceries', {
    description: read ? 'Read active groceries on the configured list.'
      : 'Add or reactivate groceries by name on the configured list. Existing item details stay unchanged.',
    inputSchema: read ? {} : { names: z.array(z.string().trim().min(1)).min(1).max(50) }
  }, async ({ names }) => {
    try {
      const client = (await getClient()).forRequest();
      if (!client.defaultListName) return errorResponse('A default list is required.');
      await client.connect(client.defaultListName);
      if (read) {
        const items = await client.getItems(false, true);
        return { ...textResponse(JSON.stringify(items)), structuredContent: { items } };
      }
      const added = [];
      for (const name of names) {
        try {
          await client.addItem(name);
          added.push(name);
        } catch {
          return errorResponse('Stopped after ' + added.length + ' successful additions. Check the list before retrying.');
        }
      }
      return textResponse('Added or reactivated ' + added.length + ' groceries.');
    } catch { return errorResponse('Could not open the configured list.'); }
  });
}
