/**
 * The one AWS SDK client this node adds (node P2-N267): a thin
 * adapter over `@aws-sdk/client-cloudwatch-logs`'s `FilterLogEvents`,
 * behind the `LogEventsClient` seam `./killedRequests.ts` defines.
 * Never imported from `src/view/` (test/viewSource.test.ts, V6/V17):
 * built only in `src/httpApp.ts`, the same way
 * `getDefaultHeldStateWriter` (src/heldState/default.ts) is.
 */

import {
  CloudWatchLogsClient,
  FilterLogEventsCommand,
} from "@aws-sdk/client-cloudwatch-logs";

import type { LogEventsClient, LogEventsPage } from "./killedRequests.js";

export class CloudWatchLogEventsClient implements LogEventsClient {
  private readonly client: CloudWatchLogsClient;

  constructor(region: string) {
    this.client = new CloudWatchLogsClient({ region });
  }

  async filterLogEvents(args: {
    logGroupName: string;
    filterPattern: string;
    startTime: number;
    endTime: number;
    limit: number;
    abortSignal: AbortSignal;
    nextToken?: string;
  }): Promise<LogEventsPage> {
    const res = await this.client.send(
      new FilterLogEventsCommand({
        logGroupName: args.logGroupName,
        filterPattern: args.filterPattern,
        startTime: args.startTime,
        endTime: args.endTime,
        limit: args.limit,
        nextToken: args.nextToken,
      }),
      { abortSignal: args.abortSignal },
    );
    return { events: res.events ?? [], nextToken: res.nextToken };
  }
}
