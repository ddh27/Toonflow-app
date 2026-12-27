import { tenantProvider } from "@/pages/multiTenant/modules";
import { beforeMemberAction } from "./memberActions";
import client from "./workspaceClient";

// 多租户下项目登记在服务端：项目编号就是文件操作使用的目录参数，页面拿不到也不需要实际路径。这些接口只在多租户模式可用。
export type WorkspaceProject = { id: string; name: string; createdAt: number; updatedAt: number };

function projectBase() {
  const base = tenantProvider("workspace.projects")?.entry.memberBase;
  if (!base) throw new Error("成员工作区暂不可用");
  return base;
}

export async function listProjects(signal?: AbortSignal) {
  const { data } = await client.get<{ data: WorkspaceProject[] }>("/list", { baseURL: projectBase(), signal });
  return data.data;
}

// 新建项目：服务端把文件夹建在本人目录下，name 被占用时自动加编号（“未命名项目 2”），返回实际用的名称。
export async function createProject(name?: string) {
  await beforeMemberAction("project.create", "create");
  const { data } = await client.post<{ data: WorkspaceProject }>("/create", name === undefined ? {} : { name }, { baseURL: projectBase() });
  return data.data;
}

// 改名连服务端的文件夹一起改：同名、项目里还有正在进行的生成或对话时会被拒绝。
export async function renameProject(id: string, name: string) {
  await client.post("/rename", { id, name }, { baseURL: projectBase() });
}

// 删除是移入回收站：项目从本人列表里消失，文件保留，管理员可以恢复。
export async function removeProject(id: string) {
  await client.post("/remove", { id }, { baseURL: projectBase() });
}

// 多租户下克隆直接生成一个新项目，不需要先选上级目录。
export async function cloneAsProject(project: { url: string; name: string }, signal?: AbortSignal) {
  await beforeMemberAction("project.create", "clone", undefined, signal);
  const { data } = await client.post<{ data: { directory: string; name?: string } }>("/clone", project, { baseURL: "/api/workspaces", signal });
  return data.data;
}

export type ProjectImage = {
  versionId: string; assetId: string; version: number; projectId: string; sourceProjectId: string; sourceName: string;
  userId: string; createdAt: number; path: string; mimeType: string; name: string; category: string; tags: string;
  state: "pending" | "ready" | "failed"; bytes: number;
};
export async function listProjectImages(signal: AbortSignal) {
  const { data } = await client.get<{ data: ProjectImage[] }>("/images", { baseURL: projectBase(), signal });
  return data.data;
}
export async function saveProjectImage(input: Pick<ProjectImage, "projectId" | "versionId" | "name" | "tags" | "category" | "path"> & { assetId?: string }) {
  await beforeMemberAction("workspace.write", "create", input.projectId);
  const { data } = await client.post<{ data: ProjectImage }>("/saveImage", input, { baseURL: projectBase() });
  return data.data;
}
export async function useProjectImage(projectId: string, sourceProjectId: string, versionId: string) {
  if (projectId !== sourceProjectId) await beforeMemberAction("workspace.write", "copy", projectId);
  const { data } = await client.post<{ data: ProjectImage }>("/useImage", { projectId, sourceProjectId, versionId }, { baseURL: projectBase() });
  return data.data;
}

export type TeamImage = Pick<ProjectImage, "name" | "tags" | "category" | "version"> & {
  id: string; publishedAt: number; projectId?: string; versionId?: string;
};
export type TeamLibrary = { joined: boolean; captain: boolean; items: TeamImage[] };
export async function listTeamImages(signal: AbortSignal) {
  const { data } = await client.get<{ data: TeamLibrary }>("/teamImages", { baseURL: projectBase(), signal });
  return data.data;
}
export async function changePublication(input: { projectId: string; versionId: string } | { id: string }) {
  await client.post("id" in input ? "/withdrawImage" : "/publishImage", input, { baseURL: projectBase() });
}
export async function previewTeamImage(id: string, signal: AbortSignal) {
  const { data } = await client.get<Blob>("/previewImage", { baseURL: projectBase(), params: { id }, responseType: "blob", signal });
  return data;
}
export async function takeTeamImage(projectId: string, publicationId: string) {
  await beforeMemberAction("workspace.write", "copy", projectId);
  const { data } = await client.post<{ data: ProjectImage }>("/takeImage", { projectId, publicationId }, { baseURL: projectBase() });
  return data.data;
}

export type ReviewVersion = {
  id: string; title: string; version: number; path: string; digest: string; submittedBy: string; submitter?: string;
  submittedAt: number; status: "pending" | "returned" | "approved"; reviewer?: string; decidedAt: number;
  note: string; timeMs: number; assets: Pick<ProjectImage, "versionId" | "name" | "version">[];
};
export type ReviewList = {
  owner: boolean; userId: string; items: ReviewVersion[];
  images: Pick<ProjectImage, "versionId" | "name" | "version" | "path">[];
};
export async function listReviews(projectId: string, signal: AbortSignal) {
  const { data } = await client.get<{ data: ReviewList }>("/reviews", { baseURL: projectBase(), params: { projectId }, signal });
  return data.data;
}
export async function submitReview(input: { projectId: string; previousId: string | null; title: string; path: string; assetIds: string[] }) {
  await beforeMemberAction("workspace.write", "copy", input.projectId);
  await client.post("/submitReview", input, { baseURL: projectBase() });
}
export async function decideReview(input: { projectId: string; id: string; status: "approved" | "returned"; note: string; timeMs: number }) {
  await client.post("/decideReview", input, { baseURL: projectBase() });
}
export async function getDelivery(projectId: string, id: string) {
  const { data } = await client.get("/delivery", { baseURL: projectBase(), params: { projectId, id } });
  return data.data;
}
