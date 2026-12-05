/**
 * Stage 41 Batch 0: createPartitionInTx allocates partitionNumber under a per-org transaction advisory lock
 * (backlog 2026-10-10 and 2026-11-21: parallel PATCH .../rooms/[id]/sides returned a raw 500 on P2002).
 * Stub transaction, no DB: asserts the order of calls and the lock key. The live proof is the parallel
 * converts test in tests/regression/api/design-tree.spec.ts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPartitionInTx, partitionNumberLockKey } from "../../lib/data/partitions";

function stubTx(opts: { room: boolean; max: number | null }) {
  const calls: string[] = [];
  let lockValues: unknown[] = [];
  const tx = {
    room: {
      findFirst: async () => {
        calls.push("room.findFirst");
        return opts.room ? { id: "r1" } : null;
      },
    },
    $queryRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push("lock");
      lockValues = values;
      return [];
    },
    partition: {
      aggregate: async () => {
        calls.push("aggregate");
        return { _max: { partitionNumber: opts.max } };
      },
      create: async ({ data }: { data: { partitionNumber: number } }) => {
        calls.push("create");
        return data;
      },
    },
  };
  return { tx: tx as never, calls, lockValues: () => lockValues };
}

const input = { roomId: "r1", label: "W1", heightMm: 2400, widthMm: 1000, organizationId: "org-1" };

test("the lock is taken after the room check and before the MAX read and the create", async () => {
  const s = stubTx({ room: true, max: 7 });
  const created = (await createPartitionInTx(s.tx, input)) as unknown as { partitionNumber: number };
  assert.deepEqual(s.calls, ["room.findFirst", "lock", "aggregate", "create"]);
  assert.equal(created.partitionNumber, 8);
});

test("the lock key is per org", async () => {
  assert.notEqual(partitionNumberLockKey("org-1"), partitionNumberLockKey("org-2"));
  const s = stubTx({ room: true, max: null });
  await createPartitionInTx(s.tx, input);
  assert.deepEqual(s.lockValues(), [partitionNumberLockKey("org-1")]);
});

test("the first partition of an org gets number 1", async () => {
  const s = stubTx({ room: true, max: null });
  const created = (await createPartitionInTx(s.tx, input)) as unknown as { partitionNumber: number };
  assert.equal(created.partitionNumber, 1);
});

test("a room outside the org throws ROOM_NOT_FOUND and takes no lock", async () => {
  const s = stubTx({ room: false, max: 3 });
  await assert.rejects(createPartitionInTx(s.tx, input), (e: unknown) => (e as { code?: string }).code === "ROOM_NOT_FOUND");
  assert.deepEqual(s.calls, ["room.findFirst"]);
});
