import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/server.js';
import { AppError, type PaymentGateway } from '../src/bookingService.js';

interface TestServer {
  baseUrl: string;
  chargeCount: () => number;
  close: () => Promise<void>;
}

async function startTestServer(holdTtlMs = 2000): Promise<TestServer> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'concert-test-'));
  const dbPath = path.join(tmpDir, 'test.db');

  let charges = 0;
  const spyGateway: PaymentGateway = {
    async charge({ simulateOutcome = 'success' }) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      if (simulateOutcome === 'decline') {
        throw new AppError(402, 'PAYMENT_DECLINED', 'Card declined.');
      }
      if (simulateOutcome === 'timeout') {
        throw new AppError(504, 'PAYMENT_GATEWAY_TIMEOUT', 'Gateway timeout.');
      }
      charges++;
      return { chargeId: `chg_test_${charges}` };
    },
  };

  const instance = createApp(
    {
      dbPath,
      holdTtlMs,
      sweepIntervalMs: 100,
    },
    spyGateway
  );
  instance.startSweeper();

  const server = await new Promise<ReturnType<typeof instance.app.listen>>((resolve) => {
    const s = instance.app.listen(0, () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    chargeCount: () => charges,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      instance.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

describe('Concert Seat Booking Concurrency & Safety', () => {
  let server: TestServer;

  beforeEach(async () => {
    server = await startTestServer(500);
  });

  after(async () => {
    // Cleanup handled per test if needed; ensure last server closes.
  });

  it('allows at most 1 winner when 50 users try to hold the same seat concurrently', async () => {
    try {
      const requests = Array.from({ length: 50 }, () =>
        fetch(`${server.baseUrl}/api/holds`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ seatIds: ['A1'] }),
        })
      );

      const responses = await Promise.all(requests);
      const statuses = responses.map((r) => r.status);
      const created = statuses.filter((s) => s === 201);
      const conflicts = statuses.filter((s) => s === 409);

      assert.equal(created.length, 1, 'Expected exactly one 201 Created response');
      assert.equal(conflicts.length, 49, 'Expected 49 409 Conflict responses');
    } finally {
      await server.close();
    }
  });

  it('enforces all-or-nothing atomic multi-seat holds', async () => {
    try {
      const firstHold = await fetch(`${server.baseUrl}/api/holds`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seatIds: ['A1'] }),
      });
      assert.equal(firstHold.status, 201);

      // Second user tries to grab [A1, A2]; since A1 is held, A2 must remain AVAILABLE.
      const secondHold = await fetch(`${server.baseUrl}/api/holds`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seatIds: ['A1', 'A2'] }),
      });
      assert.equal(secondHold.status, 409);
      const errBody = (await secondHold.json()) as { error: { unavailableSeatIds: string[] } };
      assert.deepEqual(errBody.error.unavailableSeatIds, ['A1']);

      const snapshotRes = await fetch(`${server.baseUrl}/api/concert`);
      const snapshot = (await snapshotRes.json()) as {
        seats: Array<{ id: string; status: string }>;
      };
      const seatA2 = snapshot.seats.find((s) => s.id === 'A2');
      assert.equal(seatA2?.status, 'AVAILABLE');
    } finally {
      await server.close();
    }
  });

  it('expires holds automatically and prevents charging after expiry', async () => {
    await server.close();
    server = await startTestServer(250);

    try {
      const holdRes = await fetch(`${server.baseUrl}/api/holds`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seatIds: ['B3', 'B4'] }),
      });
      assert.equal(holdRes.status, 201);
      const hold = (await holdRes.json()) as { holdId: string; holdToken: string };

      // Wait beyond the 250ms TTL so the hold expires.
      await new Promise((resolve) => setTimeout(resolve, 350));

      // Original holder attempts to pay late -> must fail with 410 and NEVER charge.
      const latePayRes = await fetch(`${server.baseUrl}/api/bookings/pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          holdId: hold.holdId,
          holdToken: hold.holdToken,
          idempotencyKey: 'late-pay-1',
          customerName: 'Late Fan',
          customerEmail: 'late@example.com',
        }),
      });
      assert.equal(latePayRes.status, 410);
      assert.equal(server.chargeCount(), 0, 'Must never charge for an expired hold');

      // Another fan can now hold and purchase B3 and B4.
      const nextHoldRes = await fetch(`${server.baseUrl}/api/holds`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seatIds: ['B3', 'B4'] }),
      });
      assert.equal(nextHoldRes.status, 201);
      const nextHold = (await nextHoldRes.json()) as { holdId: string; holdToken: string };

      const payRes = await fetch(`${server.baseUrl}/api/bookings/pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          holdId: nextHold.holdId,
          holdToken: nextHold.holdToken,
          idempotencyKey: 'next-pay-1',
          customerName: 'Fast Fan',
          customerEmail: 'fast@example.com',
        }),
      });
      assert.equal(payRes.status, 201);
      assert.equal(server.chargeCount(), 1);
    } finally {
      await server.close();
    }
  });

  it('prevents double payment on concurrent requests and supports idempotent retries', async () => {
    await server.close();
    server = await startTestServer(3000);

    try {
      const holdRes = await fetch(`${server.baseUrl}/api/holds`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seatIds: ['C5'] }),
      });
      const hold = (await holdRes.json()) as { holdId: string; holdToken: string };

      // Fire two concurrent pay requests with distinct idempotency keys.
      const [pay1, pay2] = await Promise.all([
        fetch(`${server.baseUrl}/api/bookings/pay`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            holdId: hold.holdId,
            holdToken: hold.holdToken,
            idempotencyKey: 'idem-a',
            customerName: 'Alex Rivera',
            customerEmail: 'alex@example.com',
          }),
        }),
        fetch(`${server.baseUrl}/api/bookings/pay`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            holdId: hold.holdId,
            holdToken: hold.holdToken,
            idempotencyKey: 'idem-b',
            customerName: 'Alex Rivera',
            customerEmail: 'alex@example.com',
          }),
        }),
      ]);

      const statuses = [pay1.status, pay2.status].sort();
      assert.deepEqual(statuses, [201, 409]);
      assert.equal(server.chargeCount(), 1, 'Card must only be charged once');

      // Retry with the winning idempotency key should return 200 idempotent replay.
      const winningKey = pay1.status === 201 ? 'idem-a' : 'idem-b';
      const replayRes = await fetch(`${server.baseUrl}/api/bookings/pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          holdId: hold.holdId,
          holdToken: hold.holdToken,
          idempotencyKey: winningKey,
          customerName: 'Alex Rivera',
          customerEmail: 'alex@example.com',
        }),
      });
      assert.equal(replayRes.status, 200);
      const replayBody = (await replayRes.json()) as { idempotentReplay: boolean };
      assert.equal(replayBody.idempotentReplay, true);
      assert.equal(server.chargeCount(), 1);
    } finally {
      await server.close();
    }
  });

  it('reverts PAYING back to HELD on payment decline so user can retry within hold window', async () => {
    await server.close();
    server = await startTestServer(3000);

    try {
      const holdRes = await fetch(`${server.baseUrl}/api/holds`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seatIds: ['F1'] }),
      });
      const hold = (await holdRes.json()) as { holdId: string; holdToken: string };

      const failRes = await fetch(`${server.baseUrl}/api/bookings/pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          holdId: hold.holdId,
          holdToken: hold.holdToken,
          idempotencyKey: 'retry-1',
          customerName: 'Sam Lee',
          customerEmail: 'sam@example.com',
          simulateOutcome: 'decline',
        }),
      });
      assert.equal(failRes.status, 402);

      // Retry with a new key and valid payment succeeds.
      const okRes = await fetch(`${server.baseUrl}/api/bookings/pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          holdId: hold.holdId,
          holdToken: hold.holdToken,
          idempotencyKey: 'retry-2',
          customerName: 'Sam Lee',
          customerEmail: 'sam@example.com',
          simulateOutcome: 'success',
        }),
      });
      assert.equal(okRes.status, 201);
      assert.equal(server.chargeCount(), 1);
    } finally {
      await server.close();
    }
  });
});
