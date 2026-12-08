import { InjectQueue, Processor, WorkerHost } from "@nestjs/bullmq";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { Job, Queue } from "bullmq";
import * as crypto from "node:crypto";
import { lookup } from "node:dns/promises";
import {
  and,
  eq,
  type Db,
  webhookDeliveriesTable,
  webhookEndpointsTable,
} from "@sitehaus-ecom/database";
import { DB_TOKEN } from "@sitehaus-ecom/shared";
import { isBlockedIp, webhookAllowHttp, webhookUrlProblem } from "@sitehaus-ecom/validation";

type DispatchPayload = {
  storeId: string;
  event: string;
  data: Record<string, unknown>;
};

type DeliverPayload = {
  deliveryId: string;
  url: string;
  secret: string;
  body: string;
};

/**
 * SSRF guard at delivery time. Endpoints saved before URL validation existed,
 * and hostnames whose DNS points at internal addresses, are refused here.
 * Returns a reason string when the URL must not be fetched.
 */
export async function webhookDeliveryBlockReason(
  url: string,
  resolve: (host: string) => Promise<{ address: string }[]> = (host) =>
    lookup(host, { all: true, verbatim: true }),
): Promise<string | null> {
  const problem = webhookUrlProblem(url, { allowHttp: webhookAllowHttp() });
  if (problem) return problem;

  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  let addresses: { address: string }[];
  try {
    addresses = await resolve(host);
  } catch (err: any) {
    return `DNS lookup failed: ${err?.message ?? String(err)}`;
  }
  if (addresses.length === 0) return "DNS lookup returned no addresses";
  const blocked = addresses.find((a) => isBlockedIp(a.address));
  if (blocked) return `Resolves to a private or reserved address (${blocked.address})`;
  return null;
}

@Injectable()
@Processor("ecom-webhooks")
export class WebhookProcessor extends WorkerHost {
  private readonly logger = new Logger(WebhookProcessor.name);

  constructor(
    @Inject(DB_TOKEN) private readonly db: Db,
    @InjectQueue("ecom-webhooks") private readonly webhooksQueue: Queue,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    switch (job.name) {
      case "webhook.dispatch":
        return this.handleDispatch(job);
      case "webhook.deliver":
        return this.handleDeliver(job);
      default:
        this.logger.warn(`Unhandled webhook job: ${job.name}`);
    }
  }

  private async handleDispatch(job: Job): Promise<void> {
    const { storeId, event, data } = job.data as DispatchPayload;

    const endpoints = await this.db
      .select()
      .from(webhookEndpointsTable)
      .where(
        and(eq(webhookEndpointsTable.storeId, storeId), eq(webhookEndpointsTable.isActive, true)),
      );

    const matching = endpoints.filter((ep) => (ep.events as string[]).includes(event));
    if (matching.length === 0) return;

    const timestamp = new Date().toISOString();
    const bodyObj = { event, storeId, timestamp, data };
    const body = JSON.stringify(bodyObj);

    for (const endpoint of matching) {
      const [delivery] = await this.db
        .insert(webhookDeliveriesTable)
        .values({ endpointId: endpoint.id, event, payload: bodyObj, status: "pending" })
        .returning({ id: webhookDeliveriesTable.id });

      void this.webhooksQueue.add(
        "webhook.deliver",
        {
          deliveryId: delivery.id,
          url: endpoint.url,
          secret: endpoint.secret,
          body,
        } satisfies DeliverPayload,
        { attempts: 5, backoff: { type: "exponential", delay: 10_000 } },
      );
    }

    this.logger.log(`Dispatched ${matching.length} webhook(s) for ${event} on store ${storeId}`);
  }

  private async handleDeliver(job: Job): Promise<void> {
    const { deliveryId, url, secret, body } = job.data as DeliverPayload;

    const signature = `sha256=${crypto.createHmac("sha256", secret).update(body).digest("hex")}`;

    let responseStatus: number | null = null;
    let responseBody: string | null = null;
    let success = false;

    const blockReason = await webhookDeliveryBlockReason(url);
    if (blockReason) {
      // Not retryable: mark failed and finish the job without throwing.
      this.logger.warn(`Webhook delivery ${deliveryId} to ${url} blocked: ${blockReason}`);
      await this.db
        .update(webhookDeliveriesTable)
        .set({
          status: "failed",
          attemptCount: job.attemptsMade,
          lastAttemptAt: new Date(),
          responseStatus: null,
          responseBody: `blocked: ${blockReason}`.slice(0, 500),
        })
        .where(eq(webhookDeliveriesTable.id, deliveryId));
      return;
    }

    try {
      const res = await fetch(url, {
        method: "POST",
        // Never follow redirects: a 3xx to an internal address would bypass the
        // check above. A redirect is recorded as a failed delivery.
        redirect: "manual",
        headers: {
          "Content-Type": "application/json",
          "X-SiteHaus-Signature": signature,
          "User-Agent": "SiteHaus-Webhooks/1.0",
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });

      responseStatus = res.status;
      const text = await res.text().catch(() => "");
      responseBody = text.slice(0, 500) || null;
      success = res.ok;
    } catch (err: any) {
      this.logger.error(`Webhook delivery to ${url} failed: ${err.message}`);
    }

    await this.db
      .update(webhookDeliveriesTable)
      .set({
        status: success ? "delivered" : "failed",
        attemptCount: job.attemptsMade,
        lastAttemptAt: new Date(),
        responseStatus,
        responseBody,
      })
      .where(eq(webhookDeliveriesTable.id, deliveryId));

    if (!success) {
      throw new Error(
        `Webhook delivery failed: ${responseStatus != null ? `HTTP ${responseStatus}` : "network error"}`,
      );
    }

    this.logger.log(`Webhook delivered to ${url} (delivery ${deliveryId})`);
  }
}
