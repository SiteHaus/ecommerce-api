import { z } from "zod";
import { webhookAllowHttp, webhookUrlProblem } from "./webhook-url.js";

// SSRF guard: https only (http only when NODE_ENV=development), and never a
// loopback/private/link-local/metadata address or internal hostname. The
// worker re-checks the resolved IPs at delivery time.
const webhookUrl = z
  .string()
  .url()
  .superRefine((value, ctx) => {
    const problem = webhookUrlProblem(value, { allowHttp: webhookAllowHttp() });
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });

export const webhookEventSchema = z.enum([
  "order.confirmed",
  "order.shipped",
  "order.delivered",
  "order.refunded",
  "return.requested",
  "return.approved",
  "return.refunded",
  "inventory.low",
  "product.published",
]);

export const createWebhookEndpointSchema = z.object({
  url: webhookUrl,
  events: z.array(webhookEventSchema).min(1),
});

export const updateWebhookEndpointSchema = z
  .object({
    url: webhookUrl.optional(),
    events: z.array(webhookEventSchema).min(1).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message: "At least one field required",
  });

export const webhookEndpointSchema = z.object({
  id: z.string().uuid(),
  url: z.string(),
  events: z.array(z.string()),
  isActive: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const webhookEndpointWithSecretSchema = webhookEndpointSchema.extend({
  secret: z.string(),
});

export const deleteWebhookEndpointResponse = z.object({
  message: z.string(),
});

export const webhookDeliverySchema = z.object({
  id: z.string().uuid(),
  endpointId: z.string().uuid(),
  event: z.string(),
  status: z.enum(["pending", "delivered", "failed"]),
  attemptCount: z.number(),
  lastAttemptAt: z.string().nullable(),
  responseStatus: z.number().nullable(),
  createdAt: z.string(),
});
