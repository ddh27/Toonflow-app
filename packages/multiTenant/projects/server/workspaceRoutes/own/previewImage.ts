import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@toonflow/multi-tenant-scaffold/host/lib/middleware";
import { withMediaBuffer } from "../../media";
import { previewImage } from "../../images";

const input = z.strictObject({ id: z.uuid() });

export default Router().get("/", validateFields(input.shape, "query"), (req, res) => withMediaBuffer(32, async () => {
  const image = await previewImage(req, input.parse(req.query).id);
  if (res.destroyed) return;
  const sent = new Promise<void>(resolve => {
    res.once("finish", resolve);
    res.once("close", resolve);
  });
  res.set({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'" }).type(image.mimeType).send(image.bytes);
  await sent;
}));
