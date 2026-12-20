import { test } from 'node:test';
import assert from 'node:assert/strict';
import AnyListClient from '../src/anylist-client.js';

test('meal replacement requires consent and a verified copy before removing the old event', async () => {
  const client = new AnyListClient();
  let removed = false;
  const old = { identifier: 'old', date: new Date('2026-04-01'), title: 'Soup', recipeId: 'r', delete: async () => { removed = true; } };
  const events = [old];
  let verify = false;
  client.client = {
    getMealPlanningCalendarEvents: async () => events,
    createEvent: async fields => ({ identifier: 'next', save: async () => {
      if (verify) events.push({ ...fields, identifier: 'next', date: new Date('2026-04-02') });
    } })
  };
  const update = yes => client.updateMealPlanEvent('old', { date: '2026-04-02' }, () => yes);
  assert.equal(await update(false), 'Cancelled.');
  await assert.rejects(update(true), /unverified/);
  assert.equal(removed, false);
  verify = true;
  assert.match(await update(true), /next/);
  assert.equal(events[1].recipeId, 'r');
  assert.equal(removed, true);
});
