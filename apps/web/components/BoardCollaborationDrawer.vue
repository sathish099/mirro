<script setup lang="ts">
const props = defineProps<{
  boardId: string
  token: string
  role: string
  selectedObjectId: string | null
}>()

const config = useRuntimeConfig()
const apiBase = config.public.apiBase
const activeTab = ref<'comments' | 'versions' | 'share'>('comments')

const comments = ref<Array<{ id: string; body: string; author_username?: string; object_id?: string | null; created_at: string }>>([])
const commentBody = ref('')
const attachObject = ref(true)

const versions = ref<Array<{ id: number; label: string; created_at: string }>>([])
const versionLabel = ref('')

const shareRole = ref<'editor' | 'commenter' | 'viewer'>('viewer')
const shareUrl = ref('')
const statusMessage = ref('')

const authHeaders = computed(() => ({
  Authorization: `Bearer ${props.token}`,
  'Content-Type': 'application/json',
}))

const canWrite = computed(() => props.role === 'owner' || props.role === 'editor')
const canComment = computed(() => ['owner', 'editor', 'commenter'].includes(props.role))

async function loadComments() {
  const res = await fetch(`${apiBase}/api/boards/${props.boardId}/comments`, {
    headers: { Authorization: `Bearer ${props.token}` },
  })
  if (res.ok) {
    const data = await res.json()
    comments.value = data.comments || []
  }
}

async function postComment() {
  if (!commentBody.value.trim()) return
  const res = await fetch(`${apiBase}/api/boards/${props.boardId}/comments`, {
    method: 'POST',
    headers: authHeaders.value,
    body: JSON.stringify({
      body: commentBody.value.trim(),
      objectId: attachObject.value ? props.selectedObjectId : null,
    }),
  })
  if (res.ok) {
    commentBody.value = ''
    statusMessage.value = 'Comment posted'
    await loadComments()
  }
}

async function loadVersions() {
  const res = await fetch(`${apiBase}/api/boards/${props.boardId}/versions`, {
    headers: { Authorization: `Bearer ${props.token}` },
  })
  if (res.ok) {
    const data = await res.json()
    versions.value = data.versions || []
  }
}

async function createVersion() {
  const res = await fetch(`${apiBase}/api/boards/${props.boardId}/versions`, {
    method: 'POST',
    headers: authHeaders.value,
    body: JSON.stringify({ label: versionLabel.value.trim() || undefined }),
  })
  if (res.ok) {
    versionLabel.value = ''
    statusMessage.value = 'Saved version snapshot'
    await loadVersions()
  }
}

async function restoreSnapshot(versionId: number) {
  const res = await fetch(`${apiBase}/api/boards/${props.boardId}/versions/${versionId}/restore`, {
    method: 'POST',
    headers: authHeaders.value,
  })
  if (res.ok) {
    statusMessage.value = `Restored version #${versionId}`
  }
}

async function generateShareLink() {
  const res = await fetch(`${apiBase}/api/boards/${props.boardId}/share-links`, {
    method: 'POST',
    headers: authHeaders.value,
    body: JSON.stringify({ role: shareRole.value }),
  })
  if (res.ok) {
    const data = await res.json()
    shareUrl.value = `${window.location.origin}/?share=${data.shareToken}`
    statusMessage.value = 'Share link ready'
  }
}

onMounted(() => {
  void loadComments()
  void loadVersions()
})
</script>

<template>
  <aside class="fixed top-16 right-3 z-30 flex max-h-[82vh] w-80 flex-col rounded-xl border border-slate-700 bg-slate-900/95 p-3 text-slate-100 shadow-2xl">
    <div class="mb-2 flex gap-1 rounded-lg bg-slate-950 p-1 text-xs">
      <button class="flex-1 rounded py-1" :class="activeTab === 'comments' ? 'bg-indigo-600 text-white' : 'text-slate-400'" @click="activeTab = 'comments'">Comments</button>
      <button class="flex-1 rounded py-1" :class="activeTab === 'versions' ? 'bg-indigo-600 text-white' : 'text-slate-400'" @click="activeTab = 'versions'">History</button>
      <button class="flex-1 rounded py-1" :class="activeTab === 'share' ? 'bg-indigo-600 text-white' : 'text-slate-400'" @click="activeTab = 'share'">Share</button>
    </div>

    <p v-if="statusMessage" class="mb-2 rounded bg-emerald-950/80 px-2 py-1 text-[11px] text-emerald-300">
      {{ statusMessage }}
    </p>

    <div v-if="activeTab === 'comments'" class="flex min-h-0 flex-1 flex-col gap-2">
      <form v-if="canComment" class="space-y-1.5" @submit.prevent="postComment">
        <textarea
          v-model="commentBody"
          rows="2"
          placeholder="Add comment or @mention..."
          class="w-full rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs outline-none focus:border-indigo-500"
        />
        <div class="flex items-center justify-between text-[11px] text-slate-400">
          <label class="flex items-center gap-1">
            <input v-model="attachObject" type="checkbox" :disabled="!selectedObjectId" />
            Pin to selected
          </label>
          <button type="submit" class="rounded bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white">Post</button>
        </div>
      </form>

      <div class="flex-1 space-y-1.5 overflow-y-auto pr-1">
        <div v-for="c in comments" :key="c.id" class="rounded-lg border border-slate-800 bg-slate-950/70 p-2 text-xs">
          <div class="flex justify-between text-[10px] text-slate-400">
            <span>@{{ c.author_username || 'member' }}</span>
            <span v-if="c.object_id">pinned</span>
          </div>
          <p class="mt-1 text-slate-200">{{ c.body }}</p>
        </div>
      </div>
    </div>

    <div v-else-if="activeTab === 'versions'" class="flex min-h-0 flex-1 flex-col gap-2">
      <div v-if="canWrite" class="flex gap-1.5">
        <input
          v-model="versionLabel"
          placeholder="Milestone label..."
          class="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-xs outline-none"
        />
        <button class="rounded bg-indigo-600 px-2.5 py-1 text-xs text-white" @click="createVersion">Save</button>
      </div>
      <div class="flex-1 space-y-1.5 overflow-y-auto pr-1">
        <div v-for="v in versions" :key="v.id" class="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/70 p-2 text-xs">
          <div>
            <div class="font-medium text-slate-200">{{ v.label }}</div>
            <div class="text-[10px] text-slate-400">#{{ v.id }}</div>
          </div>
          <button v-if="canWrite" class="rounded bg-slate-800 px-2 py-1 text-[11px] hover:bg-slate-700" @click="restoreSnapshot(v.id)">
            Restore
          </button>
        </div>
      </div>
    </div>

    <div v-else class="space-y-2 text-xs">
      <p class="text-slate-400">Create a role-scoped invite link for this board.</p>
      <div class="flex gap-1.5">
        <select v-model="shareRole" class="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5">
          <option value="viewer">Viewer</option>
          <option value="commenter">Commenter</option>
          <option value="editor">Editor</option>
        </select>
        <button :disabled="role !== 'owner'" class="rounded bg-indigo-600 px-3 py-1.5 text-white disabled:opacity-40" @click="generateShareLink">
          Create
        </button>
      </div>
      <input v-if="shareUrl" :value="shareUrl" readonly class="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-[11px] text-indigo-300" />
    </div>
  </aside>
</template>