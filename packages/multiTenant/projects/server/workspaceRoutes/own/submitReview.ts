import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@toonflow/multi-tenant-scaffold/host/lib/middleware";
import { trackRouteWrite } from "@toonflow/multi-tenant-scaffold/host/control";
import { success } from "@toonflow/multi-tenant-scaffold/host/lib/responseFormat";
import { submitReview } from "../../reviews";

const input = z.strictObject({ projectId: z.uuid(), previousId: z.uuid().nullable(), title: z.string().trim().min(1).max(100),
  path: z.string().max(4096).regex(/^assets\/.+\.mp4$/i), assetIds: z.array(z.uuid()).max(32) });

export default Router().post("/", validateFields(input.shape), trackRouteWrite(async (req, res) => {
  res.set("Cache-Control", "no-store").json(success(await submitReview(req, input.parse(req.body))));
}));
