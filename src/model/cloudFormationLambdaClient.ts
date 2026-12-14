/**
 * The two AWS SDK clients this node adds (node P2-N268): thin
 * adapters over `@aws-sdk/client-cloudformation`'s `DescribeStacks`
 * and `DescribeStackEvents`, and `@aws-sdk/client-lambda`'s
 * `GetFunctionConfiguration` and `GetAlias`, behind the
 * `StackInfoClient` seam `./stackInfo.ts` defines. Never imported
 * from `src/view/` (test/viewSource.test.ts, V6/V17): built only in
 * `src/httpApp.ts`, the same way `CloudWatchLogEventsClient`
 * (`./cloudWatchLogEventsClient.ts`) is.
 */

import {
  CloudFormationClient,
  DescribeStacksCommand,
  DescribeStackEventsCommand,
} from "@aws-sdk/client-cloudformation";
import {
  LambdaClient,
  GetFunctionConfigurationCommand,
  GetAliasCommand,
} from "@aws-sdk/client-lambda";

import type {
  RawAlias,
  RawFunctionConfiguration,
  RawStackDescription,
  RawStackEvent,
  StackInfoClient,
} from "./stackInfo.js";

export class CloudFormationLambdaClient implements StackInfoClient {
  private readonly cloudFormation: CloudFormationClient;
  private readonly lambda: LambdaClient;

  constructor(region: string) {
    this.cloudFormation = new CloudFormationClient({ region });
    this.lambda = new LambdaClient({ region });
  }

  async describeStack(
    stackName: string,
    abortSignal: AbortSignal,
  ): Promise<RawStackDescription> {
    const res = await this.cloudFormation.send(
      new DescribeStacksCommand({ StackName: stackName }),
      { abortSignal },
    );
    const stack = res.Stacks?.[0];
    return {
      stackStatus: stack?.StackStatus,
      stackStatusReason: stack?.StackStatusReason,
      lastUpdatedTime: stack?.LastUpdatedTime,
    };
  }

  async describeStackEvents(
    stackName: string,
    abortSignal: AbortSignal,
  ): Promise<readonly RawStackEvent[]> {
    const res = await this.cloudFormation.send(
      new DescribeStackEventsCommand({ StackName: stackName }),
      { abortSignal },
    );
    return (res.StackEvents ?? []).map((e) => ({
      timestamp: e.Timestamp,
      logicalResourceId: e.LogicalResourceId,
      resourceStatus: e.ResourceStatus,
      resourceStatusReason: e.ResourceStatusReason,
    }));
  }

  async getFunctionConfiguration(
    functionName: string,
    abortSignal: AbortSignal,
  ): Promise<RawFunctionConfiguration> {
    const res = await this.lambda.send(
      new GetFunctionConfigurationCommand({ FunctionName: functionName }),
      { abortSignal },
    );
    return {
      runtime: res.Runtime,
      memorySize: res.MemorySize,
      timeout: res.Timeout,
      codeSha256: res.CodeSha256,
      lastUpdateStatus: res.LastUpdateStatus,
    };
  }

  async getAlias(
    functionName: string,
    aliasName: string,
    abortSignal: AbortSignal,
  ): Promise<RawAlias> {
    const res = await this.lambda.send(
      new GetAliasCommand({ FunctionName: functionName, Name: aliasName }),
      { abortSignal },
    );
    return { functionVersion: res.FunctionVersion };
  }
}
