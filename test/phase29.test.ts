import assert from "node:assert/strict";
import test from "node:test";
import {
  formatTrustTierLabel,
  partitionPendingFriends,
  shouldNotifyFriendRequest,
} from "../src/components/sidebarHelpers.ts";

test("Phase 29 Desktop: partitionPendingFriends separates normal vs quarantined requests", () => {
  const accounts = [
    {
      accountKey: "acc1",
      friends: [
        {
          id: "1",
          peer_user_id: "u1",
          peer_handle: "pal@peer.example",
          peer_domain: "peer.example",
          status: "pending_in",
          intro_trust_tier: "peered",
          is_quarantined: false,
        },
        {
          id: "2",
          peer_user_id: "u2",
          peer_handle: "cold@unpeered.example",
          peer_domain: "unpeered.example",
          status: "pending_in",
          intro_trust_tier: "constellation",
          is_quarantined: true,
        },
        {
          id: "3",
          peer_user_id: "u3",
          peer_handle: "friend@local.example",
          peer_domain: "local.example",
          status: "accepted",
        },
      ],
    },
  ];
  const { pendingFriends, filteredRequests } = partitionPendingFriends(accounts);
  assert.equal(pendingFriends.length, 1);
  assert.equal(pendingFriends[0].f.peer_user_id, "u1");
  assert.equal(filteredRequests.length, 1);
  assert.equal(filteredRequests[0].f.peer_user_id, "u2");

  assert.equal(shouldNotifyFriendRequest({ is_quarantined: true }), false);
  assert.equal(shouldNotifyFriendRequest({ is_quarantined: false }), true);
  assert.equal(formatTrustTierLabel("constellation"), "Constellation");
  assert.equal(formatTrustTierLabel("contact_card"), "Contact Card");
});
