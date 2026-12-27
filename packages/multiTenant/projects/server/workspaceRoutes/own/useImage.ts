import { Router } from "express";
import { z } from "zod";
import { trackRouteWrite } from "@toonflow/multi-tenant-scaffold/host/control";
import { validateFields } from "@toonflow/multi-tenant-scaffold/host/lib/middleware";
import { success } from "@toonflow/multi-tenant-scaffold/host/lib/responseFormat";
import { storeImage } from "../../images";

const input = z.strictObject({
  projectId: z.uuid(), versionId: z.uuid(),
  sourceProjectId: z.uuid(),
});

export default Router().post("/", validateFields(input.shape), trackRouteWrite(async (req, res) => {
  res.set("Cache-Control", "no-store").json(success(await storeImage(req, input.parse(req.body))));
}));
