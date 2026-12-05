import type { ServerMessage } from "@muddown/shared";
import { expect, it } from "vitest";
import { frame, isAck, isReady, openRaw, useFixtureServer } from "./helpers.js";

const ctx = useFixtureServer({ rateLimit: { burst: 2, refill: 1 } });

const isThrottleNotice = (m: ServerMessage): boolean => m.muddown.includes("too quickly");

it("commands beyond the burst are dropped with a notice and no ack", async () => {
  const logged = ctx.server.expectError(/\[rate-limit\]/);
  const raw = openRaw(ctx.server.wsUrl);
  try {
    await raw.next(isReady);
    for (let i = 0; i < 5; i++) raw.ws.send(frame({ id: `look-${i}`, command: "look" }));

    // The notice goes out synchronously and the acks after the room loads, so wait on the whole state.
    await raw.next(() => raw.frames.filter(isAck).length >= 2 && raw.frames.some(isThrottleNotice));

    expect(raw.frames.filter(isAck).map((m) => m.meta?.commandId)).toEqual(["look-0", "look-1"]);
    const notice = raw.frames.filter(isThrottleNotice);
    expect(notice).toHaveLength(1);
    expect(notice[0].muddown).toBe(
      ':::system{type="notification"}\nYou\'re sending commands too quickly. Slow down a bit.\n:::',
    );
    await logged;
  } finally {
    raw.ws.close();
  }
});
