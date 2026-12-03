/**
 * `HELD_STATE`'s three readings (node P2-N025, C4; the specification's
 * criterion 17). This node (P2-N190) wires two of them: `off`, today's
 * path exactly, and `mirror`, which runs the held store and its
 * worker end to end beside today's git write without answering from
 * them. `on` — answering from the held state itself — belongs to the
 * child that carries criteria 9 and 13. Unset, empty or any other
 * value reads as `off`, so a deployment that has not applied this
 * node's stack update, or has not set the variable, keeps writing
 * exactly as it did before this node.
 */

export type HeldStateMode = "off" | "mirror" | "on";

const MODES: ReadonlySet<string> = new Set(["off", "mirror", "on"]);

export function readHeldStateMode(
  env: NodeJS.ProcessEnv = process.env,
): HeldStateMode {
  const raw = env.HELD_STATE?.trim();
  if (raw !== undefined && MODES.has(raw)) {
    return raw as HeldStateMode;
  }
  return "off";
}
