<template>
  <section class="projectImages" :class="{ inCanvas: directory }" aria-label="我的素材">
    <header>
      <h2 v-if="!directory">我的素材</h2>
      <el-radio-group v-if="directory || team.joined" v-model="scope" aria-label="素材范围">
        <el-radio-button v-if="directory && !shared" value="project">项目素材</el-radio-button>
        <el-radio-button v-if="!shared" value="mine">我的素材</el-radio-button>
        <el-radio-button v-if="team.joined" value="team">团队素材</el-radio-button>
      </el-radio-group>
      <el-input v-model="search" clearable placeholder="搜索名称、标签或项目" aria-label="搜索素材" />
      <el-select v-model="category" placeholder="全部类型" aria-label="素材类型">
        <el-option label="全部类型" value="" />
        <el-option v-for="item in categories" :key="item" :value="item" />
      </el-select>
      <el-button :loading="loading" @click="load">刷新</el-button>
      <el-button v-if="directory && scope !== 'team'" type="primary" :disabled="busy || !candidates?.length" @click="editing = !editing">
        {{ editing ? "收起" : "从画布入库" }}
      </el-button>
    </header>
    <p v-if="scope === 'team'">这里只显示队长发布的版本。撤回后无法继续预览或取用，已存入项目的副本保留。</p>
    <p v-else-if="!directory">在本人项目的画布中将图片入库。打开目标画布，选择“素材中心 → 我的素材”即可取用指定版本。</p>
    <p v-else-if="!candidates?.length">先在画布上传或生成图片，再将图片存为项目素材。</p>
    <el-form v-if="editing && directory && scope !== 'team'" labelPosition="top" class="imageForm" :disabled="busy" @submit.prevent="save">
      <el-form-item label="画布图片">
        <el-select v-model="path" placeholder="选择图片" aria-label="画布图片" @change="choose">
          <el-option v-for="item in candidates" :key="item.path" :value="item.path" :label="item.label">
            <img class="optionImage" :src="preview(directory, item.path)" alt="" /> {{ item.label }}
          </el-option>
        </el-select>
      </el-form-item>
      <el-form-item label="版本归属">
        <el-select v-model="assetId" placeholder="新建素材" aria-label="版本归属" @change="chooseVersion">
          <el-option value="" label="新建素材" />
          <el-option v-for="row in originals" :key="row.assetId" :value="row.assetId" :label="row.name + ' · V' + row.version + ' 后新增'" />
        </el-select>
      </el-form-item>
      <el-form-item label="素材名称"><el-input v-model="name" :maxlength="80" /></el-form-item>
      <el-form-item label="分类">
        <el-select v-model="kind" aria-label="分类"><el-option v-for="item in categories" :key="item" :value="item" /></el-select>
      </el-form-item>
      <el-form-item label="标签"><el-input v-model="tags" :maxlength="200" placeholder="多个标签用空格分隔" /></el-form-item>
      <el-button type="primary" nativeType="submit" :loading="busy" :disabled="!name.trim() || !path">确认入库</el-button>
    </el-form>
    <el-alert v-if="error" :title="error" type="error" :closable="false" />
    <div v-if="!loading && !error && !(scope === 'team' ? teamRows.length : visible.length)" class="empty">{{ search || category ? "没有符合条件的素材" : "暂无素材" }}</div>
    <div v-if="scope === 'team'" class="imageGrid" :aria-busy="loading">
      <article v-for="row in teamRows" :key="row.id">
        <strong>{{ row.name }} · V{{ row.version }}</strong>
        <span>{{ row.category }} {{ row.tags }}</span>
        <span>发布于 {{ new Date(row.publishedAt).toLocaleString() }}</span>
        <el-button :disabled="busy" @click="showPreview(row)">预览图片</el-button>
        <el-button v-if="directory && row.projectId !== directory" type="primary" :disabled="busy" @click="insert(row)">取用并插入画布</el-button>
        <el-button v-if="team.captain" :disabled="busy" @click="publish(row)">撤回发布</el-button>
      </article>
    </div>
    <el-dialog v-if="previewUrl" :modelValue="true" title="团队素材预览" width="min(900px, 92vw)" appendToBody @close="clearPreview">
      <el-image :src="previewUrl" fit="contain" style="width:100%;height:60vh" alt="已发布图片" />
    </el-dialog>
    <div v-if="scope !== 'team'" class="imageGrid" :aria-busy="loading">
      <article v-for="row in visible" :key="row.projectId + row.versionId">
        <el-image v-if="row.state === 'ready'" fit="contain" lazy :src="preview(row.projectId, row.path)" :alt="row.name">
          <template #error>图片读取失败</template>
        </el-image>
        <strong>{{ row.name }} · V{{ row.version }}</strong>
        <span>{{ row.category }} {{ row.tags }}</span>
        <span>{{ projectNames.get(row.projectId) }} · {{ new Date(row.createdAt).toLocaleString() }}</span>
        <span v-if="row.sourceProjectId !== row.projectId">取自 {{ row.sourceName }} · V{{ row.version }}</span>
        <details>
          <summary>来源与版本</summary>
          <p v-if="row.sourceProjectId">来源项目 {{ row.sourceName }} · {{ row.sourceProjectId }}</p>
          <p>素材 {{ row.assetId }}</p>
          <p>版本 {{ row.versionId }}</p>
          <p>{{ row.sourceProjectId === row.projectId ? "入库人" : "取用人" }} {{ row.userId }}</p>
        </details>
        <el-button v-if="team.captain && row.state === 'ready' && row.projectId === row.sourceProjectId"
          :disabled="busy || published(row)" @click="publish(row)">{{ published(row) ? "已发布到团队" : "发布到团队" }}</el-button>
        <span v-if="row.state !== 'ready'">{{ row.state === "failed" ? "写入失败，请重新取用或入库" : "等待写入确认" }}</span>
        <el-button v-else-if="directory" :disabled="busy" @click="insert(row)">
          {{ row.projectId === directory ? "插入画布" : "复制到本项目并插入" }}
        </el-button>
      </article>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import { listProjects, listProjectImages, changePublication, listTeamImages, previewTeamImage, takeTeamImage, type TeamImage, type TeamLibrary, saveProjectImage, useProjectImage, type ProjectImage } from "@/lib/workspaceProjects";

const props = defineProps<{ directory?: string; shared?: boolean; candidates?: { path: string; label: string }[]; initialPath?: string }>();
const emit = defineEmits<{ insert: [row: ProjectImage] }>();
const categories = ["角色", "场景", "道具"];
const rows = ref<ProjectImage[]>([]);
const projectNames = ref(new Map<string, string>());
const scope = ref(props.shared ? "team" : props.directory ? "project" : "mine");
const team = ref<TeamLibrary>({ captain: false, joined: false, items: [] });
const previewUrl = ref("");
const teamRows = computed(() => team.value.items.filter(row => (!category.value || category.value === row.category)
  && [row.name, row.tags].join(" ").toLowerCase().includes(search.value.trim().toLowerCase())));
function published(row: ProjectImage) {
  return team.value.items.some(item => item.projectId === row.projectId && item.versionId === row.versionId);
}
function clearPreview() {
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value);
  previewUrl.value = "";
}
async function showPreview(row: TeamImage) {
  busy.value = true;
  try {
    const blob = await previewTeamImage(row.id, controller.signal);
    clearPreview();
    if (!controller.signal.aborted) previewUrl.value = URL.createObjectURL(blob);
  } catch (cause) {
    if (!controller.signal.aborted) ElMessage.error(cause instanceof Error ? cause.message : "图片预览失败");
  } finally { busy.value = false; }
}
async function publish(row: TeamImage | ProjectImage) {
  const withdraw = "id" in row;
  const label = row.name + " · V" + row.version;
  const confirmed = await ElMessageBox.confirm(withdraw ? "撤回「" + label + "」？已取用的副本将保留。"
    : "确认该版本已获批准？本队成员将能预览并复制「" + label + "」，无法借此访问源项目。", withdraw ? "撤回发布" : "发布到团队",
    { confirmButtonText: withdraw ? "确认撤回" : "确认发布", cancelButtonText: "取消" }).then(() => true, () => false);
  if (!confirmed || controller.signal.aborted) return;
  busy.value = true;
  try {
    await changePublication(withdraw ? { id: row.id } : { projectId: row.projectId, versionId: row.versionId });
    await load();
    ElMessage.success(withdraw ? "已撤回发布" : "已发布到团队");
  } catch (cause) {
    ElMessage.error(cause instanceof Error ? cause.message : "发布状态更新失败");
  } finally { busy.value = false; }
}
const search = ref("");
const category = ref("");
const editing = ref(!!props.initialPath);
const path = ref(props.initialPath ?? "");
const name = ref("");
const tags = ref("");
const kind = ref("角色");
const assetId = ref("");
const error = ref("");
const loading = ref(false);
const busy = ref(false);
const controller = new AbortController();
let versionId = crypto.randomUUID();
watch([path, assetId, name, kind, tags], () => { versionId = crypto.randomUUID(); });
const originals = computed(() => {
  const items = new Map<string, ProjectImage>();
  for (const row of rows.value) {
    if (row.state !== "ready" || row.projectId !== props.directory || row.sourceProjectId !== row.projectId) continue;
    if ((items.get(row.assetId)?.version ?? 0) < row.version) items.set(row.assetId, row);
  }
  return [...items.values()];
});
const visible = computed(() => rows.value.filter(row => {
  const currentOnly = props.directory && scope.value === "project";
  if (currentOnly ? row.projectId !== props.directory : row.sourceProjectId !== row.projectId) return false;
  return (!category.value || category.value === row.category)
    && [row.name, row.tags, projectNames.value.get(row.projectId)].join(" ").toLowerCase().includes(search.value.trim().toLowerCase());
}));

function preview(directory: string, file: string) {
  return useWorkspaceFiles(directory).thumbnailUrl(file, 512);
}
function choose() {
  if (!assetId.value) name.value = props.candidates?.find(item => item.path === path.value)?.label.slice(0, 80) ?? "";
}
function chooseVersion() {
  const row = originals.value.find(item => item.assetId === assetId.value);
  if (row) {
    name.value = row.name;
    kind.value = row.category;
    tags.value = row.tags;
  } else choose();
}
async function load() {
  loading.value = true;
  error.value = "";
  try {
    const [projects, images, library] = await Promise.all([listProjects(controller.signal), listProjectImages(controller.signal), listTeamImages(controller.signal)]);
    team.value = library;
    if (!library.joined && !props.shared && scope.value === "team") scope.value = props.directory ? "project" : "mine";
    projectNames.value = new Map(projects.map(item => [item.id, item.name]));
    rows.value = images;
  } catch (cause) {
    team.value = { captain: false, joined: false, items: [] };
    if (!controller.signal.aborted) error.value = cause instanceof Error ? cause.message : "读取素材失败";
  } finally { loading.value = false; }
}
async function save() {
  if (!props.directory || busy.value || !props.candidates?.some(item => item.path === path.value)) return;
  busy.value = true;
  try {
    const result = await saveProjectImage({ projectId: props.directory, versionId, assetId: assetId.value || undefined,
      path: path.value, name: name.value, category: kind.value, tags: tags.value });
    if (controller.signal.aborted) return;
    editing.value = false;
    scope.value = "project";
    category.value = search.value = "";
    assetId.value = path.value = name.value = tags.value = "";
    kind.value = "角色";
    ElMessage.success("已保存素材版本 V" + result.version);
    await load();
  } catch (cause) {
    if (!controller.signal.aborted) ElMessage.error(cause instanceof Error ? cause.message : "素材入库失败");
  } finally { busy.value = false; }
}
async function insert(row: ProjectImage | TeamImage) {
  if (!props.directory || busy.value) return;
  busy.value = true;
  try {
    const saved = "id" in row ? await takeTeamImage(props.directory, row.id) : await useProjectImage(props.directory, row.projectId, row.versionId);
    if (!controller.signal.aborted) emit("insert", saved);
  } catch (cause) {
    if (!controller.signal.aborted) ElMessage.error(cause instanceof Error ? cause.message : "素材取用失败");
  } finally { busy.value = false; }
}
onMounted(() => { choose(); void load(); });
onBeforeUnmount(() => { controller.abort(); clearPreview(); });
</script>

<style scoped lang="scss">
.projectImages {
  min-height: 0;
  overflow: auto;
  &.inCanvas { max-height: 72vh; }
  color: var(--el-text-color-primary);
  header {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 12px;
    h2 { margin: 0 auto 0 0; font-size: 22px; }
    .el-input { width: min(100%, 260px); }
    .el-select { width: 120px; }
  }
  .imageForm {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    align-items: end;
    gap: 12px;
    padding: 16px 0;
    .el-form-item { margin: 0; }
  }
  .empty { padding: 54px 0; text-align: center; color: var(--el-text-color-secondary); }
  .imageGrid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 212px), 1fr));
    gap: 16px;
    margin-top: 16px;
    article {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 12px;
      border: 1px solid var(--el-border-color-light);
      border-radius: 12px;
      font-size: 13px;
      overflow-wrap: anywhere;
      .el-image { width: 100%; height: 148px; background: var(--el-fill-color-light); border-radius: 6px; }
      strong { font-size: 15px; }
      span, details { color: var(--el-text-color-secondary); }
      summary { cursor: pointer; }
      .el-button { margin: 0; }
    }
  }
}
.optionImage { width: 26px; height: 26px; object-fit: cover; vertical-align: middle; margin-right: 8px; }
</style>
