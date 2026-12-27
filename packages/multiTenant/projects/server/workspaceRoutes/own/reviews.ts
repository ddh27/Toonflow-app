import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@toonflow/multi-tenant-scaffold/host/lib/middleware";
import { success } from "@toonflow/multi-tenant-scaffold/host/lib/responseFormat";
import { reviews } from "../../reviews";

const input = z.strictObject({ projectId: z.uuid() });

export default Router().get("/", validateFields(input.shape, "query"), async (req, res) => {
  res.set("Cache-Control", "no-store").json(success(await reviews(req, input.parse(req.query))));
});
