import { RpcException } from "@nestjs/microservices";
import { ReturnsHandlerService } from "./returns-handler.service";

const STORE_ID = "11111111-1111-4111-8111-111111111111";
const ORDER_ID = "22222222-2222-4222-8222-222222222222";
const ITEM_ID = "33333333-3333-4333-8333-333333333333";
const DAY = 24 * 60 * 60 * 1000;

function makeService(opts: {
  deliveredAt?: Date | null;
  purchasedQty?: number;
  previouslyReturned?: number;
}) {
  const order = {
    id: ORDER_ID,
    storeId: STORE_ID,
    email: "shopper@example.com",
    status: "delivered",
    deliveredAt: opts.deliveredAt === undefined ? new Date(Date.now() - DAY) : opts.deliveredAt,
  };
  const orderItems = [
    {
      id: ITEM_ID,
      orderId: ORDER_ID,
      productName: "Widget",
      quantity: opts.purchasedQty ?? 1,
      unitPriceCents: 1000,
    },
  ];
  const previous =
    opts.previouslyReturned !== undefined
      ? [{ orderItemId: ITEM_ID, quantity: opts.previouslyReturned }]
      : [];

  const insert = jest.fn(() => {
    throw new Error("insert should not be reached");
  });
  const select = jest
    .fn()
    // order items
    .mockReturnValueOnce({ from: () => ({ where: async () => orderItems }) })
    // previously returned quantities
    .mockReturnValueOnce({
      from: () => ({ innerJoin: () => ({ where: () => ({ groupBy: async () => previous }) }) }),
    });

  const db: any = {
    query: {
      ordersTable: { findFirst: jest.fn().mockResolvedValue(order) },
      storeReturnSettingsTable: {
        findFirst: jest.fn().mockResolvedValue({
          returnWindowDays: 30,
          autoApproveUnderCents: null,
          excludedProductIds: [],
          returnReasons: [],
        }),
      },
      returnsTable: { findFirst: jest.fn().mockResolvedValue(undefined) },
    },
    select,
    insert,
  };
  const service = new ReturnsHandlerService(db, { log: jest.fn() } as any, {} as any, {} as any);
  return { service, insert };
}

const baseDto = {
  orderId: ORDER_ID,
  email: "shopper@example.com",
  reason: "Damaged",
};

async function expectRpc400(p: Promise<unknown>, message: RegExp) {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(RpcException);
    const e = (err as RpcException).getError() as { status: number; message: string };
    expect(e.status).toBe(400);
    expect(e.message).toMatch(message);
    return;
  }
  throw new Error("expected createReturn to throw");
}

describe("ReturnsHandlerService.createReturn (COM-S-08)", () => {
  it("rejects a return outside the store's return window", async () => {
    const { service, insert } = makeService({ deliveredAt: new Date(Date.now() - 31 * DAY) });
    await expectRpc400(
      service.createReturn(STORE_ID, {
        ...baseDto,
        items: [{ orderItemId: ITEM_ID, quantity: 1 }],
      }),
      /Return window of 30 days has expired/,
    );
    expect(insert).not.toHaveBeenCalled();
  });

  it("rejects a delivered order with no delivery date", async () => {
    const { service } = makeService({ deliveredAt: null });
    await expectRpc400(
      service.createReturn(STORE_ID, {
        ...baseDto,
        items: [{ orderItemId: ITEM_ID, quantity: 1 }],
      }),
      /delivery date/,
    );
  });

  it("rejects duplicate orderItemId lines", async () => {
    const { service, insert } = makeService({ purchasedQty: 1 });
    await expectRpc400(
      service.createReturn(STORE_ID, {
        ...baseDto,
        items: [
          { orderItemId: ITEM_ID, quantity: 1 },
          { orderItemId: ITEM_ID, quantity: 1 },
        ],
      }),
      /Duplicate return line/,
    );
    expect(insert).not.toHaveBeenCalled();
  });

  it("rejects a quantity above what was purchased", async () => {
    const { service } = makeService({ purchasedQty: 2 });
    await expectRpc400(
      service.createReturn(STORE_ID, {
        ...baseDto,
        items: [{ orderItemId: ITEM_ID, quantity: 3 }],
      }),
      /more than purchased/,
    );
  });

  it("counts units already returned on earlier returns", async () => {
    const { service, insert } = makeService({ purchasedQty: 2, previouslyReturned: 2 });
    await expectRpc400(
      service.createReturn(STORE_ID, {
        ...baseDto,
        items: [{ orderItemId: ITEM_ID, quantity: 1 }],
      }),
      /more than purchased/,
    );
    expect(insert).not.toHaveBeenCalled();
  });

  it("lets a valid in-window return through to the insert", async () => {
    const { service, insert } = makeService({ purchasedQty: 2, previouslyReturned: 1 });
    await expect(
      service.createReturn(STORE_ID, {
        ...baseDto,
        items: [{ orderItemId: ITEM_ID, quantity: 1 }],
      }),
    ).rejects.toThrow("insert should not be reached");
    expect(insert).toHaveBeenCalled();
  });
});
