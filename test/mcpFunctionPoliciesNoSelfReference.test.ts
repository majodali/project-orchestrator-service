import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * P2-N299: two Deploy runs failed at changeset creation on
 * 2026-12-14 with "Circular dependency between resources: [...
 * McpFunction, McpFunctionRole ...]". `McpFunction.Properties.Policies`
 * is one statement list, which SAM renders as an inline policy on the
 * role it generates for the function (`McpFunctionRole`, since
 * `McpFunction` names no `Role:`); any statement in that list whose
 * `Resource` (or anything else CloudFormation resolves) names
 * `McpFunction` makes the generated role depend on the function that
 * already depends on the role, which CloudFormation refuses. This is
 * the exact shape of that failure — the plan's own words
 * (docs/plans/p2-n299-deploy-circular-dependency.md, "Preventing a
 * reintroduction") — read here with no AWS call, the same style as
 * test/routeGatewayCoverage.test.ts.
 *
 * What this catches: a line under `McpFunction.Properties.Policies`
 * that names `McpFunction` (a `Ref`, or `McpFunction` inside a `Sub`
 * string).
 *
 * What this cannot catch: a self-reference added anywhere else in
 * the template, or one that cycles through a third resource instead
 * of naming `McpFunction` directly — this check is the one shape that
 * already happened, not a general circular-dependency detector.
 */

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), "..", "..");
const TEMPLATE = readFileSync(path.join(REPO_ROOT, "template.yaml"), "utf-8");

/** The text of `McpFunction.Properties.Policies` alone — not the
 * function's other properties, several of which legitimately name
 * `McpFunction` (its own aliases' `FunctionName`, for one) without
 * sitting in the policy list SAM renders onto the generated role. */
function mcpFunctionPoliciesBlock(template: string): string {
  const resourceHeader = "\n  McpFunction:\n";
  const resourceStart = template.indexOf(resourceHeader);
  if (resourceStart === -1) {
    throw new Error("template.yaml has no McpFunction resource");
  }
  const resourceBodyStart = resourceStart + resourceHeader.length;
  const nextResourceOffset = template
    .slice(resourceBodyStart)
    .search(/\n {2}\S/);
  const resourceBody =
    nextResourceOffset === -1
      ? template.slice(resourceBodyStart)
      : template.slice(
          resourceBodyStart,
          resourceBodyStart + nextResourceOffset,
        );

  const policiesHeader = "\n      Policies:\n";
  const policiesStart = resourceBody.indexOf(policiesHeader);
  if (policiesStart === -1) {
    throw new Error("McpFunction.Properties has no Policies list");
  }
  const policiesBodyStart = policiesStart + policiesHeader.length;
  const nextSiblingOffset = resourceBody
    .slice(policiesBodyStart)
    .search(/\n {6}\S/);
  return nextSiblingOffset === -1
    ? resourceBody.slice(policiesBodyStart)
    : resourceBody.slice(
        policiesBodyStart,
        policiesBodyStart + nextSiblingOffset,
      );
}

describe("McpFunction.Properties.Policies names no self-reference (P2-N299)", () => {
  it("contains no reference to McpFunction", () => {
    const policies = mcpFunctionPoliciesBlock(TEMPLATE);
    const selfReference = /\bMcpFunction\b/.exec(policies);
    expect(
      selfReference,
      "A statement under McpFunction.Properties.Policies names " +
        "McpFunction. SAM renders that list as an inline policy on " +
        "McpFunctionRole, the role McpFunction already depends on, " +
        "so this is a circular dependency CloudFormation will refuse " +
        "at the changeset — move the statement into its own " +
        "AWS::IAM::Policy naming McpFunctionRole by `Roles:` instead.",
    ).toBeNull();
  });
});
