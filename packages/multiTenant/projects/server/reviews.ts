import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import type { Request } from "express";
import { mkdir, writeAtomic } from "@toonflow/file";
import { enterpriseEdition, useAccounts } from "@toonflow/multi-tenant-scaffold";
import { accessControl, assertUserRequest, dataDirectory, requestIdentity } from "@toonflow/multi-tenant-scaffold/host/control";
import { getCapability } from "@toonflow/multi-tenant-scaffold/host/registry";
import { assertStorageAvailable, beginWorkspaceWrite, commitFile, lockWorkspaceFiles, resolveWorkspace, resolveWorkspacePath } from "@toonflow/multi-tenant-scaffold/host/utils/workspace/projects";
import { openProjectStore, type Review } from "../tables";
import { readMedia, withMediaBuffer } from "./media";
import { imagePath } from "./images";
import { projects } from "./projectStore";

type Submit = { projectId: string; previousId: string | null; title: string; path: string; assetIds: string[] };
type Decision = { projectId: string; id: string; status: "returned" | "approved"; note: string; timeMs: number };
type Reference = { versionId: string; name: string; version: number; digest: string; path: string };

function fail(message: string, status = 409): never {
  throw Object.assign(new Error(message), { status });
}
async function context(req: Request, projectId: string, ownerOnly = false) {
  assertUserRequest(req);
  const user = requestIdentity(req);
  if (!enterpriseEdition || user?.role !== "user") fail("当前账号不可审阅样片", 403);
  const project = await projects.accessProject(user.id, projectId);
  const owner = project.ownerUserId === user.id;
  if (ownerOnly && !owner) fail("只有项目所有者可以确认审阅或导出交付清单", 403);
  const root = await resolveWorkspace(req, projectId);
  if (projects.location(project) !== root) fail("项目已变化，请重新打开");
  await assertStorageAvailable(req);
  const db = await openProjectStore(dataDirectory) ?? fail("项目数据源不可用", 503);
  return { project, root, db, owner, userId: user.id };
}
type Context = Awaited<ReturnType<typeof context>>;
async function verify(ctx: Context, trx: unknown) {
  const project = await projects.accessProject(ctx.userId, ctx.project.id, trx);
  if (project.ownerVersion !== ctx.project.ownerVersion || project.ownerUserId !== ctx.project.ownerUserId) fail("项目已变化，请重新打开");
  return ctx.db.latestReview(project.id, trx);
}
const reviewPath = (id: string) => "assets/reviews/" + id + ".mp4";
function describe(row: Review) {
  return { ...row, path: reviewPath(row.id), assets: JSON.parse(row.assets) as Reference[] };
}
async function withAssets<T>(ctx: Context, ids: string[], paths: string[], run: (assets: Reference[]) => Promise<T>) {
  const files = [];
  for (const versionId of new Set(ids)) {
    const row = await ctx.db.image(ctx.project.id, versionId);
    if (!row || row.state !== "ready") fail("请只选择本项目的可用素材");
    const path = imagePath(row);
    const file = await resolveWorkspacePath(ctx.root, path);
    files.push({ file, row, asset: { versionId, name: row.name, version: row.version, digest: row.digest, path } });
  }
  const unlock = lockWorkspaceFiles([...paths, ...files.map(item => item.file.path)]);
  try {
    for (const { file, row } of files) await readMedia(file.path, 32, row);
    return await run(files.map(item => item.asset));
  } finally { unlock(); }
}
export function reviews(req: Request, input: { projectId: string }) {
  return accessControl(async () => {
    const { db, owner, userId, project } = await context(req, input.projectId);
    const versions = await db.reviews(project.id);
    const names = await useAccounts(dataDirectory).directory.names([...new Set(versions.flatMap(row =>
      row.decidedBy ? [row.submittedBy, row.decidedBy] : [row.submittedBy]))]);
    const items = versions.map(row => ({ ...describe(row), submitter: names.get(row.submittedBy),
      reviewer: row.decidedBy ? names.get(row.decidedBy) : null }));
    const images = (await db.reviewImages(project.id)).map(row => ({ ...row, path: imagePath(row) }));
    return { items, owner, userId, images };
  });
}
export function submitReview(req: Request, input: Submit) {
  return accessControl(async () => {
    const ctx = await context(req, input.projectId);
    const id = randomUUID();
    const source = await resolveWorkspacePath(ctx.root, input.path);
    const target = await resolveWorkspacePath(ctx.root, reviewPath(id), true);
    return withAssets(ctx, input.assetIds, [source.path, target.path], assets => withMediaBuffer(128, async () => {
      const media = await readMedia(source.path, 128);
      if (media.bytes.length < 12 || media.bytes.toString("latin1", 4, 8) !== "ftyp") fail("请选择 MP4 样片", 400);
      const permit = await beginWorkspaceWrite({ project: input.projectId, target: target.path, bytes: media.bytes.length }, ctx.userId, ctx.project.ownerUserId);
      let committed = false;
      try {
        committed = await commitFile(ctx.userId, permit, async () => {
          await mkdir(dirname(target.path), { recursive: true });
          await writeAtomic(target.path, media.bytes, { exclusive: true });
        }, async trx => {
          const previous = await verify(ctx, trx);
          if ((previous?.id ?? null) !== input.previousId || previous?.status === "pending") fail("已有新版本或待审样片，请刷新");
          if (previous?.status === "returned" && previous.submittedBy !== ctx.userId && !ctx.owner) fail("由原提交人或项目所有者提交返修版", 403);
          await ctx.db.submitReview({ id, projectId: input.projectId, version: (previous?.version ?? 0) + 1, title: input.title,
            digest: media.digest, bytes: media.bytes.length, assets: JSON.stringify(assets), submittedBy: ctx.userId,
            submittedAt: Date.now(), status: "pending", decidedBy: null, decidedAt: 0, note: "", timeMs: 0 }, trx);
        });
      } finally { await permit?.(committed); }
      return id;
    }));
  });
}
async function withVerifiedSample<T>(ctx: Context, id: string, approved: boolean, run: (sample: ReturnType<typeof describe>) => Promise<T>) {
  const latest = await ctx.db.latestReview(ctx.project.id);
  if (!latest || latest.id !== id || latest.status !== (approved ? "approved" : "pending")) fail("样片版本或审阅状态已变化，请刷新");
  const row = describe(latest);
  const file = await resolveWorkspacePath(ctx.root, row.path);
  return withAssets(ctx, row.assets.map(asset => asset.versionId), [file.path], async assets => {
    if (assets.length !== row.assets.length || assets.some((asset, i) => {
      const saved = row.assets[i];
      return asset.versionId !== saved.versionId || asset.version !== saved.version || asset.digest !== saved.digest ||
        asset.path !== saved.path || asset.name !== saved.name;
    })) fail("引用素材与提审版本不一致，请重新提交");
    await readMedia(file.path, 128, row);
    return run(row);
  });
}
export function decideReview(req: Request, input: Decision) {
  return accessControl(async () => {
    const ctx = await context(req, input.projectId, true);
    if (input.status === "returned" && !input.note) fail("退回时请填写返修意见", 400);
    const decide = () => ctx.db.transaction(async trx => {
      const latest = await verify(ctx, trx);
      if (!latest || latest.id !== input.id || latest.status !== "pending") fail("样片已处理，请刷新");
      await ctx.db.decideReview(input.id, { status: input.status, note: input.note, timeMs: input.timeMs, decidedAt: Date.now(), decidedBy: ctx.userId }, trx);
    });
    return input.status === "approved" ? withVerifiedSample(ctx, input.id, false, decide) : decide();
  });
}
export function delivery(req: Request, input: { projectId: string; id: string }) {
  return accessControl(async () => {
    const ctx = await context(req, input.projectId, true);
    return withVerifiedSample(ctx, input.id, true, async sample => {
      const wallet = getCapability<{ projectUsage(projectId: string): Promise<unknown> }>("wallet.service");
      const projectUsage = await wallet?.projectUsage?.(input.projectId) ?? null;
      const latest = await ctx.db.transaction(trx => verify(ctx, trx));
      if (latest?.id !== sample.id || latest.status !== "approved") fail("样片版本已变化，请刷新");
      return { projectName: ctx.project.name, sample, projectUsage, exportedAt: Date.now() };
    });
  });
}
