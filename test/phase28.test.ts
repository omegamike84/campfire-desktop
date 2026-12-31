import assert from "node:assert/strict";
import test from "node:test";
import {
  FEDERATION_POSTURES,
  deriveFederationPosture,
  postureToSettingsPatch,
} from "../src/components/admin/adminHelpers.ts";
import {
  REACHABILITY_OPTIONS,
  deriveDiscoverabilityLabel,
} from "../src/components/settings/settingsHelpers.ts";

test("Desktop Phase 28 exposes 4 coherent federation postures", () => {
  assert.deepEqual(
    FEDERATION_POSTURES.map((p) => p.id),
    ["isolated", "peered_cards", "constellation", "open"],
  );
  assert.equal(deriveFederationPosture({ federation_enabled: false, dm_federation_policy: "open" }), "isolated");
  assert.equal(deriveFederationPosture({ federation_enabled: true, dm_federation_policy: "local_only" }), "isolated");
  assert.equal(deriveFederationPosture({ federation_enabled: true, dm_federation_policy: "peered_only" }), "peered_cards");
  assert.equal(deriveFederationPosture({ federation_enabled: true, dm_federation_policy: "constellation" }), "constellation");
  assert.equal(deriveFederationPosture({ federation_enabled: true, dm_federation_policy: "open" }), "open");

  const peered = postureToSettingsPatch("peered_cards");
  assert.equal(peered.allow_contact_card_dms, true);
  assert.equal(peered.default_federation_discoverability, "leases_only");
  assert.equal(postureToSettingsPatch("constellation").default_federation_discoverability, "constellation");
  assert.equal(postureToSettingsPatch("open").default_federation_discoverability, "anyone");
});

test("Desktop Phase 28 reachability descriptions explain coupled key visibility", () => {
  for (const opt of REACHABILITY_OPTIONS) {
    assert.ok(opt.description.length > 20);
  }
  assert.match(deriveDiscoverabilityLabel("contact_card_only"), /leases/i);
  assert.match(deriveDiscoverabilityLabel("peered_servers"), /peered/i);
  assert.match(deriveDiscoverabilityLabel("constellation_servers"), /constellation/i);
  assert.match(deriveDiscoverabilityLabel("message_requests"), /anyone/i);
});
