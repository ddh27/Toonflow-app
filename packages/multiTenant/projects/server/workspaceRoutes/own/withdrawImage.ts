import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@toonflow/multi-tenant-scaffold/host/lib/middleware";
import { trackRouteWrite } from "@toonflow/multi-tenant-scaffold/host/control";
import { success } from "@toonflow/multi-tenant-scaffold/host/lib/responseFormat";
import { withdrawImage } from "../../images";

const input = z.strictObject({ id: z.uuid() });

export default Router().post("/", validateFields(input.shape), trackRouteWrite(async (req, res) => {
  res.set("Cache-Control", "no-store").json(success(await withdrawImage(req, input.parse(req.body).id)));
}));
