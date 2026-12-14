import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * P2-N222, criterion 3: `HeldStateTable`, `HeldStateMirrorDeadLetterQueue`,
 * `HeldStateMirrorQueue`, and `HeldStateMirrorEventSourceMapping` (node
 * P2-N190) each rolled back every production deploy since they merged,
 * because template.yaml named no deploy-role statement for any of them
 * and nothing caught that before merge (this node's own "Why"). This
 * check is the cause's removal: a pull request that adds a resource
 * type to template.yaml with no entry in the map below fails here,
 * naming the type and both documents, instead of only failing the next
 * real deploy.
 *
 * What this catches: a `Type:` in template.yaml's `Resources:` block
 * with no entry in COVERED_RESOURCE_TYPES, or an entry whose named Sid
 * no longer appears in the document it names.
 *
 * What this cannot catch: whether the statement named for a type
 * actually grants the actions that type's own properties need (that
 * derivation is manual — see each document's own "Statement by
 * statement" sections); whether a document's live JSON has actually
 * been applied to the real IAM role; or a type and Sid added to this
 * map without the statement really covering it, which would read as
 * covered here and fail only at the next real deploy, the same way
 * this node's own gap did. This map is a hand-maintained record of
 * intent, not a parser of IAM policy or a connection to AWS.
 */

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), "..", "..");
const TEMPLATE = readFileSync(path.join(REPO_ROOT, "template.yaml"), "utf-8");
const PRODUCTION_DOC = readFileSync(
  path.join(REPO_ROOT, "docs", "deploy-role-permissions.md"),
  "utf-8",
);
const PREVIEW_DOC = readFileSync(
  path.join(REPO_ROOT, "docs", "deploy-role-permissions-preview.md"),
  "utf-8",
);

/** Every resource type this pair of documents is known to cover, each
 * by the Sid of the statement that grants it in each document. Widen
 * this, and add a statement to both documents, before adding a new
 * resource type to template.yaml's Resources block — not after. */
const COVERED_RESOURCE_TYPES: Record<
  string,
  { production: string; preview: string }
> = {
  "AWS::S3::Bucket": {
    production: "PlanStateBucketManagement",
    preview: "PlanStateBucketManagement",
  },
  "AWS::DynamoDB::Table": {
    production: "HeldStateTableManagement",
    preview: "HeldStateTableManagement",
  },
  "AWS::SQS::Queue": {
    production: "HeldStateMirrorQueueManagement",
    preview: "HeldStateMirrorQueueManagement",
  },
  "AWS::Serverless::Function": {
    production: "LambdaFunctionAliasesAndFunctionUrls",
    preview: "LambdaFunctionAliasesAndFunctionUrls",
  },
  "AWS::Lambda::Alias": {
    production: "LambdaFunctionAliasesAndFunctionUrls",
    preview: "LambdaFunctionAliasesAndFunctionUrls",
  },
  "AWS::Lambda::EventSourceMapping": {
    production: "HeldStateMirrorEventSourceMappingManagement",
    preview: "HeldStateMirrorEventSourceMappingManagement",
  },
  "AWS::Lambda::Url": {
    production: "LambdaFunctionAliasesAndFunctionUrls",
    preview: "LambdaFunctionAliasesAndFunctionUrls",
  },
  "AWS::Lambda::Permission": {
    production: "LambdaFunctionAliasesAndFunctionUrls",
    preview: "LambdaFunctionAliasesAndFunctionUrls",
  },
  "AWS::Serverless::HttpApi": {
    production: "ApiGatewayV2AuthoringHasNoResourceLevelPermissions",
    preview: "ApiGatewayV2AuthoringHasNoResourceLevelPermissions",
  },
  "AWS::ApiGatewayV2::Integration": {
    production: "ApiGatewayV2AuthoringHasNoResourceLevelPermissions",
    preview: "ApiGatewayV2AuthoringHasNoResourceLevelPermissions",
  },
  "AWS::ApiGatewayV2::Route": {
    production: "ApiGatewayV2AuthoringHasNoResourceLevelPermissions",
    preview: "ApiGatewayV2AuthoringHasNoResourceLevelPermissions",
  },
  // node P2-N290 — the owner's custom domain.
  "AWS::CertificateManager::Certificate": {
    production: "AcmCertificateRequestForTheOneDomain",
    preview: "AcmIsNotThePreviewStacks",
  },
  "AWS::Route53::RecordSet": {
    production: "Route53ChangeRecordsInTheOneHostedZone",
    preview: "Route53IsNotThePreviewStacks",
  },
  "AWS::ApiGatewayV2::DomainName": {
    production: "ApiGatewayV2AuthoringHasNoResourceLevelPermissions",
    preview: "ApiGatewayCustomDomainsAreNotThePreviewStacks",
  },
  "AWS::ApiGatewayV2::ApiMapping": {
    production: "ApiGatewayV2AuthoringHasNoResourceLevelPermissions",
    preview: "ApiGatewayCustomDomainsAreNotThePreviewStacks",
  },
  // node P2-N299 — a standalone AWS::IAM::Policy naming McpFunctionRole
  // by `Roles:` is written with the same iam:PutRolePolicy /
  // DeleteRolePolicy / GetRolePolicy calls IamExecutionRoleManagement
  // already grants for AWS::IAM::Role.Policies on that same role; no
  // new statement, in either document.
  "AWS::IAM::Policy": {
    production: "IamExecutionRoleManagement",
    preview: "IamExecutionRoleManagement",
  },
};

/** Every resource type template.yaml's `Resources:` block declares,
 * deduplicated. Reads only that block, so a `Type:` under `Parameters:`
 * (e.g. a parameter's own `Type: String`) is never mistaken for one. */
function resourceTypesInTemplate(): string[] {
  const start = TEMPLATE.indexOf("\nResources:");
  if (start === -1) {
    throw new Error("template.yaml has no top-level Resources: block");
  }
  const resourcesBlock = TEMPLATE.slice(start);
  const types = [...resourcesBlock.matchAll(/^\s{2,}Type:\s*(AWS::\S+)/gm)].map(
    (m) => m[1]!,
  );
  return [...new Set(types)];
}

describe("every resource type in template.yaml is covered by both deploy-role documents (P2-N222, criterion 3)", () => {
  const types = resourceTypesInTemplate();

  it("found at least the resource types this test was written against", () => {
    // A sanity floor, not a ceiling: if this drops to zero, the
    // Resources: block parsing above broke silently rather than the
    // template losing every resource.
    expect(types.length).toBeGreaterThan(0);
  });

  for (const type of types) {
    it(type, () => {
      const covering = COVERED_RESOURCE_TYPES[type];
      expect(
        covering,
        `template.yaml declares a resource of type ${type} that neither ` +
          `docs/deploy-role-permissions.md nor ` +
          `docs/deploy-role-permissions-preview.md is recorded as covering. ` +
          `Add a statement for it to both documents (see either document's ` +
          `"Statement by statement" sections for the pattern and sourcing ` +
          `this project expects), then add its Sid to ` +
          `COVERED_RESOURCE_TYPES in this file.`,
      ).toBeDefined();
      if (covering === undefined) return;
      expect(
        PRODUCTION_DOC.includes(`"Sid": "${covering.production}"`),
        `COVERED_RESOURCE_TYPES names "${covering.production}" as ${type}'s ` +
          `statement in docs/deploy-role-permissions.md, but that document's ` +
          `policy JSON has no statement with that Sid any more.`,
      ).toBe(true);
      expect(
        PREVIEW_DOC.includes(`"Sid": "${covering.preview}"`),
        `COVERED_RESOURCE_TYPES names "${covering.preview}" as ${type}'s ` +
          `statement in docs/deploy-role-permissions-preview.md, but that ` +
          `document's policy JSON has no statement with that Sid any more.`,
      ).toBe(true);
    });
  }
});
