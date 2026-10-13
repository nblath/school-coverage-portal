/**
 * Suite: Release-request workflow & fresh Offer_ID re-issue (RULE 3) (`tests/suites/03-releases.test.js`)
 */
const { test, assert, bootstrap, today, T } = require('../harness');

test('teacher release-request workflow + cancel request + admin approval/denial re-issues fresh Offer_ID', () => {
  const env = bootstrap();
  env.call('createTeacherAbsenceDay', T('adoe'), today(), ['3']);
  env.as(T('egarcia'));
  const oldId = env.call('getDashboardData').slots[0].offerId;
  env.call('claimCoverageSlot', oldId, '', {});

  // 1. Teachers cannot unilaterally remove coverage via releaseCoverageSlot
  const directRel = env.call('releaseCoverageSlot', oldId);
  assert.strictEqual(directRel.ok, false);
  assert.strictEqual(directRel.status, 'FORBIDDEN');

  // 2. Another teacher cannot request release for someone else's slot
  env.as(T('hkim'));
  assert.strictEqual(env.call('requestSlotRelease', oldId, 'Not my slot').status, 'FORBIDDEN');

  // 3. Covering teacher must provide a reason to request release
  env.as(T('egarcia'));
  assert.strictEqual(env.call('requestSlotRelease', oldId, '   ').status, 'INVALID');
  const reqRes = env.call('requestSlotRelease', oldId, 'IEP meeting with parent');
  assert.ok(reqRes.ok, reqRes.message);
  assert.strictEqual(reqRes.status, 'RELEASE_REQUESTED');
  assert.strictEqual(reqRes.data.slots[0].pendingRelease, true);
  assert.strictEqual(reqRes.data.slots[0].releaseReason, 'IEP meeting with parent');
  assert.strictEqual(reqRes.data.pendingReleases.length, 1);

  // 4. Teacher can cancel their own pending release request
  const cancelReqRes = env.call('cancelSlotReleaseRequest', oldId);
  assert.ok(cancelReqRes.ok, cancelReqRes.message);
  assert.strictEqual(cancelReqRes.data.slots[0].pendingRelease, false);
  assert.strictEqual(cancelReqRes.data.pendingReleases.length, 0);

  // 5. Re-submit and Admin denies release request first
  env.call('requestSlotRelease', oldId, 'IEP meeting with parent');
  env.as('admin@school.edu');
  const denyRes = env.call('denySlotRelease', oldId, 'Please cover first 20 mins');
  assert.ok(denyRes.ok, denyRes.message);
  assert.strictEqual(denyRes.data.slots[0].pendingRelease, false);

  // 6. Teacher requests again and Admin approves -> releases and re-opens with fresh Offer_ID (RULE 3)
  env.as(T('egarcia'));
  env.call('requestSlotRelease', oldId, 'Rescheduled emergency');
  env.as('admin@school.edu');
  const r = env.call('approveSlotRelease', oldId);
  assert.ok(r.ok, r.message);
  assert.strictEqual(r.data.slots.length, 1);
  assert.notStrictEqual(r.data.slots[0].offerId, oldId);
  assert.ok(r.data.slots[0].isOpen);
  // Stale claim on the old token is rejected.
  env.as(T('egarcia'));
  assert.strictEqual(env.call('claimCoverageSlot', oldId, '', {}).status, 'EXPIRED');
});
