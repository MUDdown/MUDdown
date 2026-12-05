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

    const notice = raw.frames.filter(isThrottleNotice);
    expect(notice).toHaveLength(1);
    expect(notice[0].muddown).toBe(
      ':::system{type="notification"}\nYou\'re sending commands too quickly. Slow down a bit.\n:::',
    );
    await logged;

    // Wait out one token refill (1 token per second), then probe: the bucket is usable again, and the
    // three dropped commands never ran late, so only look-0, look-1 and the probe were acked.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    raw.ws.send(frame({ id: "probe", command: "look" }));
    await raw.next((m) => m.meta?.commandId === "probe" && m.meta.commandDone === true);

    expect(raw.frames.filter(isAck).map((m) => m.meta?.commandId)).toEqual(["look-0", "look-1", "probe"]);
    const afterReady = raw.frames.slice(raw.frames.findIndex(isReady) + 1);
    expect(afterReady.filter((m) => m.type === "room")).toHaveLength(3);
  } finally {
    raw.ws.close();
  }
});
