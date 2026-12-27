<template>
  <section class="projectReviews" :aria-busy="busy">
    <header>
      <el-select v-if="latest" v-model="selected" aria-label="审阅版本" :disabled="busy">
        <el-option v-for="item in list.items" :key="item.id" :value="item.id" :label="'V' + item.version + ' · ' + item.title + ' · ' + statuses[item.status]" />
      </el-select>
      <span v-else>本项目尚未提交样片</span>
      <el-button :disabled="busy" @click="load">刷新</el-button>
    </header>
    <el-alert v-if="error" :title="error" type="error" :closable="false" />
    <div v-if="current" class="reviewDetail">
      <videoPlayer v-if="url" ref="player" :key="current.id" :src="url" :label="current.title" :startTime="current.timeMs / 1000" />
      <aside>
        <strong>V{{ current.version }} · {{ statuses[current.status] }}</strong>
        <span>提交人 {{ current.submitter || current.submittedBy }} · {{ new Date(current.submittedAt).toLocaleString() }}</span>
        <span v-if="current.decidedAt">{{ current.reviewer }} · {{ new Date(current.decidedAt).toLocaleString() }}</span>
        <span v-if="current.status === 'returned'">返修人 {{ current.submitter || current.submittedBy }}</span>
        <p v-if="current.note">{{ (current.timeMs / 1000).toFixed(2) }} 秒 · {{ current.note }}</p>
        <details>
          <summary>引用素材（{{ current.assets.length }}）</summary>
          <p v-for="item in current.assets" :key="item.versionId">{{ item.name }} · V{{ item.version }} · {{ item.versionId }}</p>
        </details>
        <template v-if="current.id === latest?.id && current.status === 'pending' && list.owner">
          <el-input v-model="note" type="textarea" :rows="3" :maxlength="1000" aria-label="审阅意见" placeholder="在需要修改的位置暂停，填写返修意见" />
          <div>
            <el-button :disabled="busy || !note.trim()" @click="decide('returned')">退回返修</el-button>
            <el-button type="primary" :disabled="busy || !url" @click="decide('approved')">确认通过</el-button>
          </div>
        </template>
        <el-button v-if="list.owner && current.id === latest?.id && current.status === 'approved'" :disabled="busy" @click="download">导出交付清单</el-button>
      </aside>
    </div>
    <el-form v-if="canSubmit" labelPosition="top" :disabled="busy" @submit.prevent="submit">
      <h3>{{ latest ? "提交新版样片" : "提交样片" }}</h3>
      <p v-if="!videos.length">请先在当前画布添加 MP4 视频，单个样片不超过 128 MiB。</p>
      <template v-else>
        <el-form-item label="画布视频">
          <el-select v-model="path" placeholder="选择 MP4 视频" @change="chooseVideo">
            <el-option v-for="item in videos" :key="item.path" :label="item.label" :value="item.path" />
          </el-select>
        </el-form-item>
        <el-form-item label="样片名称"><el-input v-model="title" :maxlength="100" /></el-form-item>
        <el-form-item label="选择实际使用的画布素材">
          <el-select v-model="assetIds" multiple collapseTags :multipleLimit="32" placeholder="未使用入库素材可留空">
            <el-option v-for="item in options" :key="item.versionId" :label="item.name + ' · V' + item.version + ' · ' + item.versionId.slice(0, 8)" :value="item.versionId" />
          </el-select>
        </el-form-item>
        <el-button nativeType="submit" type="primary" :disabled="!path || !title.trim()">提交审阅</el-button>
      </template>
    </el-form>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import videoPlayer from "@/components/videoPlayer.vue";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import { listReviews, submitReview, decideReview, getDelivery, type ReviewList } from "@/lib/workspaceProjects";

type Candidate = { path: string; label: string };
const props = defineProps<{ directory: string; videos: Candidate[]; images: Candidate[] }>();
const controller = new AbortController();
const files = useWorkspaceFiles(props.directory);
const statuses = { pending: "待审阅", returned: "已退回", approved: "已通过" };
const list = ref<ReviewList>({ owner: false, userId: "", items: [], images: [] });
const selected = ref("");
const latest = computed(() => list.value.items[0]);
const current = computed(() => list.value.items.find(row => row.id === selected.value));
const canSubmit = computed(() => !!list.value.userId && (!latest.value || (current.value === latest.value && latest.value.status !== "pending"
  && (latest.value.status === "approved" || list.value.owner || list.value.userId === latest.value.submittedBy))));
const options = computed(() => list.value.images.filter(row => props.images.some(item => item.path === row.path)));
const path = ref("");
const title = ref("");
const assetIds = ref<string[]>([]);
const note = ref("");
const busy = ref(false);
const error = ref("");
const url = ref("");
const player = ref<InstanceType<typeof videoPlayer>>();
watch(current, async (row, _, clean) => {
  url.value = note.value = "";
  if (!row) return;
  const source = files.acquireUrl(row.path);
  clean(() => source.release());
  const address = await source.url;
  if (current.value === row && !controller.signal.aborted) url.value = address;
});
function chooseVideo() {
  title.value = props.videos.find(item => item.path === path.value)?.label.slice(0, 100) ?? "";
}
async function run(action: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try { await action(); }
  catch (cause) { if (!controller.signal.aborted) error.value = cause instanceof Error ? cause.message : "审阅操作失败"; }
  finally { busy.value = false; }
}
async function refresh() {
  list.value = await listReviews(props.directory, controller.signal);
  selected.value = latest.value?.id ?? "";
  assetIds.value = [];
  path.value = title.value = "";
}
function load() { void run(refresh); }
function submit() {
  if (!canSubmit.value || !props.videos.some(item => item.path === path.value)) return;
  void run(async () => {
    await submitReview({ projectId: props.directory, previousId: latest.value?.id ?? null, title: title.value.trim(), path: path.value, assetIds: assetIds.value });
    if (!controller.signal.aborted) await refresh();
  });
}
function decide(status: "returned" | "approved") {
  const row = current.value;
  if (!row) return;
  const seconds = player.value?.getCurrentTime();
  if (seconds === undefined || !Number.isFinite(seconds)) return void ElMessage.warning("请等样片加载后再审阅");
  player.value?.pause();
  void run(async () => {
    await decideReview({ projectId: props.directory, id: row.id, status, note: note.value.trim(), timeMs: Math.round(seconds * 1000) });
    if (!controller.signal.aborted) await refresh();
  });
}
function download() {
  const row = current.value;
  if (!row) return;
  void run(async () => {
    const data = await getDelivery(props.directory, row.id);
    if (controller.signal.aborted) return;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    link.download = "deliveryV" + row.version + ".json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1500);
  });
}
onMounted(load);
onBeforeUnmount(() => controller.abort());
</script>

<style scoped lang="scss">
.projectReviews {
  display: grid;
  gap: 18px;
  max-height: 76vh;
  overflow: auto;
  header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .reviewDetail {
    display: grid;
    grid-template-columns: minmax(0, 1.7fr) minmax(250px, 1fr);
    align-items: start;
    gap: 20px;
    .videoPlayer { height: auto; max-height: 48vh; }
    aside {
      display: grid;
      gap: 12px;
      overflow-wrap: anywhere;
      strong { font-size: 17px; }
      span { color: var(--el-text-color-secondary); }
      p { white-space: pre-wrap; margin: 4px 0; }
      summary { cursor: pointer; }
    }
  }
  form {
    display: grid;
    gap: 12px;
    grid-template-columns: repeat(3, minmax(0, 1fr)) auto;
    align-items: end;
    border-top: 1px solid var(--el-border-color);
    padding-top: 14px;
    h3, p { grid-column: 1 / -1; margin: 0; }
    .el-form-item { margin: 0; }
  }
  @media (max-width: 760px) {
    .reviewDetail, form { grid-template-columns: 1fr; }
  }
}
</style>
