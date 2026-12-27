import { Router } from "express";
import { success } from "@toonflow/multi-tenant-scaffold/host/lib/responseFormat";
import { teamImages } from "../../images";

export default Router().get("/", async (req, res) => {
  res.set("Cache-Control", "no-store").json(success(await teamImages(req)));
});
