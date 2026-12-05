import { describe, expect, it } from "vitest";

import { readHeldStateMode } from "../src/heldState/settings.js";

describe("readHeldStateMode (node P2-N025, C4; criterion 17)", () => {
  it("reads off when HELD_STATE is unset", () => {
    expect(readHeldStateMode({})).toBe("off");
  });

  it("reads off for an empty or unrecognized value", () => {
    expect(readHeldStateMode({ HELD_STATE: "" })).toBe("off");
    expect(readHeldStateMode({ HELD_STATE: "sideways" })).toBe("off");
  });

  it("reads mirror and on when set to those exact values", () => {
    expect(readHeldStateMode({ HELD_STATE: "mirror" })).toBe("mirror");
    expect(readHeldStateMode({ HELD_STATE: "on" })).toBe("on");
  });

  it("trims surrounding whitespace", () => {
    expect(readHeldStateMode({ HELD_STATE: " mirror \n" })).toBe("mirror");
  });
});
