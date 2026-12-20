import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startAnyListStandIn } from './anylist-stand-in.js';
const { default: AnyListClient } = await import('../src/anylist-client.js');

const waitFor = async (condition) => {
  const deadline = Date.now() + 3000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

describe('AnyListClient against a stand-in AnyList', () => {
  let standIn;
  before(async () => { standIn = await startAnyListStandIn(); });
  after(async () => {
    await standIn.close();
  });

  const clients = [];
  afterEach(async () => {
    const done = clients.splice(0);
    await Promise.all(done.map((c) => c.disconnect()));
  });

  const lists = () => standIn.userData.shoppingListsResponse.newLists;

  // AnyList tells the client over the websocket that the account changed.
  const push = async (client, message) => {
    await waitFor(() => standIn.openSockets() > 0);
    for (const socket of standIn.sockets) socket.send(message);
    await waitFor(() => client.client._userDataStale);
  };

  const newClient = () => {
    const client = new AnyListClient({
      username: 'a@example.com',
      password: 'pw',
    });
    clients.push(client);
    return client;
  };

  it('finds a list created after sign-in once AnyList pushes the change', async () => {
    lists().splice(1);
    const client = newClient();
    await client.connect('Groceries');

    assert.equal(client.client.userDataFile, null);
    assert.equal(client.client.credentialsFile, null);
    lists().push({ identifier: 'costco', name: 'Costco', timestamp: 2, items: [] });
    await push(client, 'refresh-shopping-lists');

    const list = await client.connect('Costco');
    assert.equal(list.name, 'Costco');
    assert.deepEqual(client.getLists().map((l) => l.name), ['Groceries', 'Costco']);
  });

  it('shows items added to the selected list after a push', async () => {
    lists().splice(1);
    lists()[0].items = [];
    const client = newClient();
    await client.connect('Groceries');

    lists()[0] = {
      ...lists()[0],
      timestamp: 3,
      items: [{ identifier: 'milk', listId: 'groceries', name: 'Milk', checked: false }],
    };
    await push(client, 'refresh-shopping-lists');

    const list = await client.connect('Groceries');
    assert.deepEqual(list.items.map((i) => i.name), ['Milk']);
  });

  it('shares one sign-in between concurrent first calls', async () => {
    standIn.tokensIssued = 0;
    standIn.sockets = [];
    const client = newClient();

    await Promise.all([client.connect('Groceries'), client.login(), client.connect('Groceries')]);

    assert.equal(standIn.tokensIssued, 1);
    await waitFor(() => standIn.openSockets() === 1);
    assert.equal(standIn.sockets.length, 1);
    await client.disconnect();
    await waitFor(() => standIn.openSockets() === 0);
  });

  it('closes a sign-in that finishes after disconnect', async () => {
    standIn.sockets = [];
    const client = newClient();

    const signingIn = client.login();
    await client.disconnect();
    await signingIn;

    assert.equal(client.client, null);
    await waitFor(() => standIn.openSockets() === 0);
  });

});
