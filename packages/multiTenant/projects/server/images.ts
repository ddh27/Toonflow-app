import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import type { Request } from "express";
import { lstat, mkdir, writeAtomic } from "@toonflow/file";
import { enterpriseEdition } from "@toonflow/multi-tenant-scaffold";
import { accessControl, assertUserRequest, dataDirectory, requestIdentity } from "@toonflow/multi-tenant-scaffold/host/control";
import { assertStorageAvailable, beginWorkspaceWrite, commitFile, lockWorkspaceFiles, resolveWorkspace, resolveWorkspacePath } from "@toonflow/multi-tenant-scaffold/host/utils/workspace/projects";
import { openProjectStore, type ProjectImage } from "../tables";
import { getCapability } from "@toonflow/multi-tenant-scaffold/host/registry";
import type { createGroups } from "../groups";
import { readMedia, withMediaBuffer } from "./media";
import { projects } from "./projectStore";

type SaveImage = { projectId: string; versionId: string; assetId?: string; path: string; name: string; category: string; tags: string };
type UseImage = { projectId: string; sourceProjectId: string; versionId: string };

function fail(message: string, status = 409): never {
  throw Object.assign(new Error(message), { status });
}
async function context(req: Request) {
  assertUserRequest(req);
  const user = requestIdentity(req);
  if (!enterpriseEdition || user?.role !== "user") fail("当前账号不可使用素材中心", 403);
  const db = await openProjectStore(dataDirectory) ?? fail("项目数据源不可用", 503);
  return { userId: user.id, db };
}
export function imagePath(row: Pick<ProjectImage, "mimeType" | "versionId">) {
  return "assets/imageLibrary/" + row.versionId + "." + row.mimeType.slice(6);
}
function describe(row: ProjectImage) {
  const { digest, ...image } = row;
  if (image.publicationId) image.sourceProjectId = "";
  return { ...image, path: imagePath(row) };
}
export async function listImages(req: Request) {
  return accessControl(async () => {
    const { userId, db } = await context(req);
    return (await db.images(userId)).map(describe);
  });
}

async function readImage(path: string) {
  const { bytes, digest } = await readMedia(path, 32);
  const header = bytes.subarray(0, 12).toString("hex");
  const mimeType = header.startsWith("89504e470d0a1a0a") ? "image/png" : header.startsWith("ffd8ff") ? "image/jpeg"
    : /^52494646.{8}57454250/.test(header) ? "image/webp" : undefined;
  if (!mimeType) fail("仅支持 PNG、JPEG 和 WebP 图片，请确认文件未发生变化", 400);
  return { bytes, mimeType, digest };
}

type ImageContext = Awaited<ReturnType<typeof context>>;
function imageTeam(userId: string, transaction?: unknown, publish = false) {
  return getCapability<Pick<ReturnType<typeof createGroups>, "imageTeam">>("team.access")?.imageTeam?.(userId, transaction, publish);
}
export async function teamImages(req: Request) {
  return accessControl(async () => {
    const { userId, db } = await context(req);
    const team = await imageTeam(userId);
    const captain = team?.ownerUserId === userId;
    const list = team?.sharingId ? await db.publications(team.sharingId, team.ownerUserId) : [];
    return { captain, joined: !!team, items: list.map(({ projectId, versionId, ...info }) =>
      captain ? { ...info, projectId, versionId } : info) };
  });
}
async function published({ userId, db }: ImageContext, publicationId: string, transaction?: unknown) {
  const team = await imageTeam(userId, transaction);
  if (!team?.sharingId) fail("团队素材不可用", 404);
  const item = await db.publication(publicationId, transaction);
  if (!item || item.sharingId !== team.sharingId || item.teamId !== team.id || item.ownerId !== team.ownerUserId) fail("团队素材不可用", 404);
  return { ...item, revision: team.revision };
}
async function publishedFile(db: ImageContext["db"], item: Awaited<ReturnType<typeof published>>) {
  const project = await db.getProject(item.projectId);
  if (!project || project.deletedAt || project.transferUntil > Date.now() || project.ownerUserId !== item.ownerId) fail("团队素材不可用", 404);
  const row = await db.image(project.id, item.versionId);
  if (!row || row.state !== "ready" || row.sourceProjectId !== project.id || row.userId !== item.ownerId) fail("团队素材不可用", 404);
  const root = projects.location(project);
  if (!(await lstat(root)).isDirectory()) fail("团队素材不可用", 404);
  const file = await resolveWorkspacePath(root, imagePath(row));
  const image = await readImage(file.path);
  if (image.digest !== row.digest) fail("已发布图片已变化，请队长重新确认");
  return { project, row, file, image };
}
export async function previewImage(req: Request, id: string) {
  return accessControl(async () => {
    const actor = await context(req);
    await assertStorageAvailable(req);
    const item = await published(actor, id);
    const { image } = await publishedFile(actor.db, item);
    if ((await published(actor, id)).revision !== item.revision) fail("团队已变化，请刷新");
    return image;
  });
}
export async function publishImage(req: Request, input: { projectId: string; versionId: string }) {
  return accessControl(async () => {
    const { db, userId } = await context(req);
    const root = await resolveWorkspace(req, input.projectId);
    const row = await db.image(input.projectId, input.versionId);
    if (!row || row.userId !== userId || row.sourceProjectId !== input.projectId || row.state !== "ready") fail("只能发布自己入库的图片版本", 403);
    const file = await resolveWorkspacePath(root, imagePath(row));
    await readMedia(file.path, 32, row);
    return db.transaction(async trx => {
      const source = await projects.accessProject(userId, input.projectId, trx);
      if (source.ownerUserId !== userId || projects.location(source) !== root) fail("项目已变化");
      const team = await imageTeam(userId, trx, true);
      if (!team?.sharingId || team.ownerUserId !== userId) fail("只有队长可以发布素材", 403);
      return db.publish({ ...input, id: randomUUID(), ownerId: userId, teamId: team.id, sharingId: team.sharingId,
        publishedAt: Date.now(), withdrawnAt: 0 }, trx);
    });
  });
}
export async function withdrawImage(req: Request, id: string) {
  return accessControl(async () => {
    const { db, userId } = await context(req);
    await db.transaction(async trx => {
      const team = await imageTeam(userId, trx);
      if (!team?.sharingId || team.ownerUserId !== userId) fail("只有队长可以撤回素材", 403);
      await db.withdraw(id, userId, team.sharingId, trx);
    });
  });
}

type TakeImage = { projectId: string; publicationId: string };
export async function storeImage(req: Request, input: SaveImage | UseImage | TakeImage) {
  return withMediaBuffer(32, () => accessControl(async () => {
    const { userId, db } = await context(req);
    const publication = "publicationId" in input ? await published({ userId, db }, input.publicationId) : undefined;
    const shared = publication && await publishedFile(db, publication);
    const sourceId = "sourceProjectId" in input ? input.sourceProjectId : input.projectId;
    async function owned(id: string, transaction?: unknown) {
      const project = await projects.accessProject(userId, id, transaction);
      if (project.ownerUserId !== userId) fail("只能管理本人项目的素材", 403);
      return project;
    }
    const source = shared?.project ?? await owned(sourceId);
    const target = shared ? await projects.accessProject(userId, input.projectId) : input.projectId === sourceId ? source : await owned(input.projectId);
    const sourceRoot = shared ? projects.location(source) : await resolveWorkspace(req, source.id);
    const targetRoot = source === target ? sourceRoot : await resolveWorkspace(req, target.id);
    if (sourceRoot !== projects.location(source) || targetRoot !== projects.location(target)) fail("项目已变化，请重新打开");
    await assertStorageAvailable(req);
    const original = "sourceProjectId" in input ? await db.image(source.id, input.versionId) : shared?.row;
    if ("sourceProjectId" in input && (!original || original.userId !== userId || source !== target && original.sourceProjectId !== source.id || original.state !== "ready")) {
      fail("素材版本不存在或不可用", 404);
    }
    const relative = "path" in input ? input.path : imagePath(original!);
    const from = shared?.file ?? await resolveWorkspacePath(sourceRoot, relative);
    const image = shared?.image ?? await readImage(from.path);
    if (original && original.digest !== image.digest) fail("素材文件已变化，无法取用此版本");
    if (original && source === target) {
      await owned(source.id);
      return describe(original);
    }
    if (publication && source.id === target.id) fail("该图片已在来源项目中，请在其他项目取用");
    const versionId = "publicationId" in input ? input.publicationId : input.versionId;
    const row = await db.planImage({
      projectId: target.id, versionId, sourceProjectId: source.id, sourceName: publication ? "团队素材" : source.name,
      publicationId: publication?.id ?? null, userId: target.ownerUserId,
      assetId: publication?.id ?? original?.assetId ?? ("path" in input && input.assetId || versionId), version: original?.version ?? 1,
      name: "path" in input ? input.name : original!.name,
      category: "path" in input ? input.category : original!.category,
      tags: "path" in input ? input.tags : original!.tags,
      digest: image.digest, mimeType: image.mimeType, bytes: image.bytes.length, state: "pending", createdAt: Date.now(),
    }, original?.versionId);
    try {
      const to = await resolveWorkspacePath(targetRoot, imagePath(row), true);
      const unlock = lockWorkspaceFiles([from.path, to.path]);
      try {
        const existing = await lstat(to.path).catch(error => {
          if (error.code !== "ENOENT") throw error;
          return undefined;
        });
        if (existing) await readMedia(to.path, 32, row);
        const permit = existing ? undefined : await beginWorkspaceWrite({ project: target.id, bytes: row.bytes, target: to.path }, userId, target.ownerUserId);
        let committed = false;
        try {
          committed = await commitFile(userId, permit, async () => {
            if (!existing) {
              await mkdir(dirname(to.path), { recursive: true });
              await writeAtomic(to.path, image.bytes, { exclusive: true });
            }
          }, async transaction => {
            for (const previous of (source === target ? [source] : [source, target]).sort((a, b) => a.id.localeCompare(b.id))) {
              const current = await db.getProject(previous.id, transaction);
              if (!current || current.deletedAt || current.transferUntil > Date.now() || current.name !== previous.name ||
                current.ownerUserId !== previous.ownerUserId || current.ownerVersion !== previous.ownerVersion) fail("项目已变化，请重新打开");
            }
            if (publication) {
              await projects.accessProject(userId, target.id, transaction);
              const current = await published({ userId, db }, publication.id, transaction);
              if (current.revision !== publication.revision) fail("团队权限已变化，请重试");
              await db.recordUse(publication.id, userId, target.id, transaction);
            }
            await db.imageState(row, "ready", transaction);
          });
        } finally { await permit?.(committed); }
      } finally { unlock(); }
      return describe({ ...row, state: "ready", ...(publication ? { publicationId: publication.id, sourceName: "团队素材" } : {}) });
    } catch (error) {
      await db.imageState(row, "failed");
      throw error;
    }
  }));
}
