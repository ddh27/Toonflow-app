import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@toonflow/multi-tenant-scaffold/host/lib/middleware";
import { trackRouteWrite } from "@toonflow/multi-tenant-scaffold/host/control";
import { success } from "@toonflow/multi-tenant-scaffold/host/lib/responseFormat";
import { decideReview } from "../../reviews";

const input = z.strictObject({ projectId: z.uuid(), id: z.uuid(), status: z.enum(["returned", "approved"]),
  note: z.string().trim().max(1000), timeMs: z.number().int().min(0).max(2147483647) });

export default Router().post("/", validateFields(input.shape), trackRouteWrite(async (req, res) => {
  res.set("Cache-Control", "no-store").json(success(await decideReview(req, input.parse(req.body))));
}));
