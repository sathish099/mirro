<script setup lang="ts">
const props = defineProps<{
  boardId: string
  token: string
  role: string
  selectedObjectId: string | null
  theme?: 'light' | 'dark'
}>()

const isLight = computed(() => (props.theme || 'light') === 'light')

const config = useRuntimeConfig()
const apiBase = config.public.apiBase
const activeTab = ref<'comments' | 'versions' | 'share'>('comments')
const isOpen = ref(true)

const comments = ref<Array<{ id: string; body: string; author_username?: string; object_id?: string | null; created_at: string }>>([])
const commentBody = ref('')
const attachObject = ref(true)

const versions = ref<Array<{ id: number; label: string; created_at: string }>>([])
const versionLabel = ref('')

const shareRole = ref<'editor' | 'commenter' | 'viewer'>('viewer')
const shareUrl = ref('')
const statusMessage = ref('')
const errorMessage = ref('')
const isSubmitting = ref(false)

function formatDate(iso?: string) {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString()
}

async function copyShareUrl() {
  if (!shareUrl.value) return
  try {
    await navigator.clipboard.writeText(shareUrl.value)
    statusMessage.value = 'Share link copied'
  } catch {
    errorMessage.value = 'Could not copy link to clipboard.'
  }
}

const authHeaders = computed(() => ({
  Authorization: `Bearer ${props.token}`,
  'Content-Type': 'application/json',
}))

const canWrite = computed(() => props.role === 'owner' || props.role === 'editor')
const canComment = computed(() => ['owner', 'editor', 'commenter'].includes(props.role))

async function loadComments() {
  try {
    const res = await fetch(`${apiBase}/api/boards/${props.boardId}/comments`, {
      headers: { Authorization: `Bearer ${props.token}` },
    })
    if (!res.ok) {
      errorMessage.value = 'Failed to load comments.'
      return
    }
    const data = await res.json()
    comments.value = data.comments || []
  } catch {
    errorMessage.value = 'Network error loading comments.'
  }
}

async function postComment() {
  if (!commentBody.value.trim()) return
  errorMessage.value = ''
  statusMessage.value = ''
  try {
    const res = await fetch(`${apiBase}/api/boards/${props.boardId}/comments`, {
      method: 'POST',
      headers: authHeaders.value,
      body: JSON.stringify({
        body: commentBody.value.trim(),
        objectId: attachObject.value ? props.selectedObjectId : null,
      }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      errorMessage.value = data.error || 'Failed to post comment.'
      return
    }
    commentBody.value = ''
    statusMessage.value = 'Comment posted'
    await loadComments()
  } catch {
    errorMessage.value = 'Network error posting comment.'
  }
}

async function loadVersions() {
  try {
    const res = await fetch(`${apiBase}/api/boards/${props.boardId}/versions`, {
      headers: { Authorization: `Bearer ${props.token}` },
    })
    if (!res.ok) {
      errorMessage.value = 'Failed to load version history.'
      return
    }
    const data = await res.json()
    versions.value = data.versions || []
  } catch {
    errorMessage.value = 'Network error loading versions.'
  }
}

async function createVersion() {
  errorMessage.value = ''
  statusMessage.value = ''
  try {
    const res = await fetch(`${apiBase}/api/boards/${props.boardId}/versions`, {
      method: 'POST',
      headers: authHeaders.value,
      body: JSON.stringify({ label: versionLabel.value.trim() || undefined }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      errorMessage.value = data.error || 'Failed to save snapshot.'
      return
    }
    versionLabel.value = ''
    statusMessage.value = 'Saved version snapshot'
    await loadVersions()
  } catch {
    errorMessage.value = 'Network error saving snapshot.'
  }
}

async function restoreSnapshot(versionId: number) {
  if (!window.confirm(`Restore version #${versionId}? Current board state will be replaced.`)) return
  errorMessage.value = ''
  statusMessage.value = ''
  isSubmitting.value = true
  try {
    const res = await fetch(`${apiBase}/api/boards/${props.boardId}/versions/${versionId}/restore`, {
      method: 'POST',
      headers: authHeaders.value,
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      errorMessage.value = data.error || 'Failed to restore snapshot.'
      return
    }
    statusMessage.value = `Restored version #${versionId}`
  } catch {
    errorMessage.value = 'Network error restoring snapshot.'
  } finally {
    isSubmitting.value = false
  }
}

async function generateShareLink() {
  errorMessage.value = ''
  statusMessage.value = ''
  try {
    const res = await fetch(`${apiBase}/api/boards/${props.boardId}/share-links`, {
      method: 'POST',
      headers: authHeaders.value,
      body: JSON.stringify({ role: shareRole.value }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      errorMessage.value = data.error || 'Failed to create share link.'
      return
    }
    const origin = import.meta.client ? window.location.origin : ''
    shareUrl.value = `${origin}/?share=${data.shareToken}`
    statusMessage.value = 'Share link ready'
  } catch {
    errorMessage.value = 'Network error creating share link.'
  }
}

function openShare() {
  activeTab.value = 'share'
  isOpen.value = true
}

onMounted(() => {
  if (import.meta.client && window.innerWidth < 768) {
    isOpen.value = false
  }
  void loadComments()
  void loadVersions()
})
</script>

<template>
  <!-- Prominent Top-Right Share Button (Miro/Figma style) -->
  <button
    type="button"
    aria-label="Share board"
    class="fixed top-3 right-3 z-40 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-lg transition hover:bg-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
    @click="openShare"
  >
    Share
  </button>

  <button
    v-if="!isOpen"
    type="button"
    aria-label="Open collaboration drawer"
    class="fixed top-16 right-3 z-30 rounded-lg border px-3 py-1.5 text-xs font-medium shadow-lg"
    :class="isLight ? 'border-slate-200 bg-white/95 text-slate-800 hover:bg-slate-100' : 'border-slate-700 bg-slate-900/95 text-slate-100 hover:bg-slate-800'"
    @click="isOpen = true"
  >
    Panel
  </button>

  <aside
    v-else
    class="fixed top-16 right-3 z-30 flex max-h-[82vh] w-[min(20rem,calc(100vw-1.5rem))] flex-col rounded-xl border p-3 shadow-2xl backdrop-blur"
    :class="isLight ? 'border-slate-200 bg-white/95 text-slate-800' : 'border-slate-700 bg-slate-900/95 text-slate-100'"
  >
    <div class="mb-2 flex items-center gap-1">
      <div role="tablist" aria-label="Collaboration panel tabs" class="flex flex-1 gap-1 rounded-lg p-1 text-xs" :class="isLight ? 'bg-slate-100' : 'bg-slate-950'">
        <button type="button" role="tab" :aria-selected="activeTab === 'comments'" class="flex-1 rounded py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" :class="activeTab === 'comments' ? 'bg-indigo-600 text-white' : (isLight ? 'text-slate-600 hover:text-slate-900' : 'text-slate-400')" @click="activeTab = 'comments'">Comments</button>
        <button type="button" role="tab" :aria-selected="activeTab === 'versions'" class="flex-1 rounded py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" :class="activeTab === 'versions' ? 'bg-indigo-600 text-white' : (isLight ? 'text-slate-600 hover:text-slate-900' : 'text-slate-400')" @click="activeTab = 'versions'">History</button>
        <button type="button" role="tab" :aria-selected="activeTab === 'share'" class="flex-1 rounded py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" :class="activeTab === 'share' ? 'bg-indigo-600 text-white' : (isLight ? 'text-slate-600 hover:text-slate-900' : 'text-slate-400')" @click="activeTab = 'share'">Share</button>
      </div>
      <button
        type="button"
        aria-label="Collapse collaboration drawer"
        class="rounded-lg px-2 py-1.5 text-xs"
        :class="isLight ? 'bg-slate-100 text-slate-600 hover:bg-slate-200' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'"
        @click="isOpen = false"
      >
        &times;
      </button>
    </div>

    <p v-if="errorMessage" role="alert" class="mb-2 rounded bg-rose-950/80 px-2 py-1 text-[11px] text-rose-300">
      {{ errorMessage }}
    </p>
    <p v-if="statusMessage" role="status" class="mb-2 rounded bg-emerald-950/80 px-2 py-1 text-[11px] text-emerald-300">
      {{ statusMessage }}
    </p>

    <div v-if="activeTab === 'comments'" class="flex min-h-0 flex-1 flex-col gap-2">
      <form v-if="canComment" class="space-y-1.5" @submit.prevent="postComment">
        <textarea
          v-model="commentBody"
          rows="2"
          aria-label="Comment text"
          placeholder="Add comment or @mention..."
          class="w-full rounded-lg border p-2 text-xs outline-none focus:border-indigo-500 focus-visible:ring-2 focus-visible:ring-indigo-500"
          :class="isLight ? 'border-slate-300 bg-slate-50 text-slate-900 placeholder:text-slate-400' : 'border-slate-700 bg-slate-950 text-slate-100 placeholder:text-slate-500'"
        />
        <div class="flex items-center justify-between text-[11px]" :class="isLight ? 'text-slate-600' : 'text-slate-400'">
          <label class="flex items-center gap-1">
            <input v-model="attachObject" type="checkbox" :disabled="!selectedObjectId" />
            Pin to selected
          </label>
          <button type="submit" class="rounded bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white">Post</button>
        </div>
      </form>

      <div class="flex-1 space-y-1.5 overflow-y-auto pr-1">
        <p v-if="comments.length === 0" class="rounded-lg border border-dashed p-3 text-center text-[11px]" :class="isLight ? 'border-slate-300 text-slate-500' : 'border-slate-800 text-slate-400'">
          No comments yet.
        </p>
        <div v-for="c in comments" :key="c.id" class="rounded-lg border p-2 text-xs" :class="isLight ? 'border-slate-200 bg-slate-50' : 'border-slate-800 bg-slate-950/70'">
          <div class="flex justify-between gap-2 text-[10px]" :class="isLight ? 'text-slate-500' : 'text-slate-400'">
            <span>@{{ c.author_username || 'member' }}</span>
            <span>{{ c.object_id ? 'pinned · ' : '' }}{{ formatDate(c.created_at) }}</span>
          </div>
          <p class="mt-1" :class="isLight ? 'text-slate-800' : 'text-slate-200'">{{ c.body }}</p>
        </div>
      </div>
    </div>

    <div v-else-if="activeTab === 'versions'" class="flex min-h-0 flex-1 flex-col gap-2">
      <div v-if="canWrite" class="flex gap-1.5">
        <input
          v-model="versionLabel"
          aria-label="Milestone label"
          placeholder="Milestone label..."
          class="flex-1 rounded-lg border px-2 py-1 text-xs outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          :class="isLight ? 'border-slate-300 bg-slate-50 text-slate-900 placeholder:text-slate-400' : 'border-slate-700 bg-slate-950 text-slate-100 placeholder:text-slate-500'"
        />
        <button class="rounded bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-indigo-500" @click="createVersion">Save</button>
      </div>
      <div class="flex-1 space-y-1.5 overflow-y-auto pr-1">
        <p v-if="versions.length === 0" class="rounded-lg border border-dashed p-3 text-center text-[11px]" :class="isLight ? 'border-slate-300 text-slate-500' : 'border-slate-800 text-slate-400'">
          No snapshots saved yet.
        </p>
        <div v-for="v in versions" :key="v.id" class="flex items-center justify-between rounded-lg border p-2 text-xs" :class="isLight ? 'border-slate-200 bg-slate-50' : 'border-slate-800 bg-slate-950/70'">
          <div>
            <div class="font-medium" :class="isLight ? 'text-slate-800' : 'text-slate-200'">{{ v.label }}</div>
            <div class="text-[10px]" :class="isLight ? 'text-slate-500' : 'text-slate-400'">#{{ v.id }} · {{ formatDate(v.created_at) }}</div>
          </div>
          <button v-if="canWrite" :disabled="isSubmitting" class="rounded px-2 py-1 text-[11px] font-medium disabled:opacity-40" :class="isLight ? 'bg-slate-200 text-slate-800 hover:bg-slate-300' : 'bg-slate-800 text-slate-200 hover:bg-slate-700'" @click="restoreSnapshot(v.id)">
            Restore
          </button>
        </div>
      </div>
    </div>

    <div v-else class="space-y-2 text-xs">
      <p :class="isLight ? 'text-slate-600' : 'text-slate-400'">Create a role-scoped invite link for this board.</p>
      <ul class="space-y-1 rounded-lg border p-2 text-[11px]" :class="isLight ? 'border-slate-200 bg-slate-50 text-slate-600' : 'border-slate-800 bg-slate-950/70 text-slate-300'">
        <li><strong :class="isLight ? 'text-slate-900' : 'text-slate-100'">Viewer:</strong> view canvas &amp; live cursors</li>
        <li><strong :class="isLight ? 'text-slate-900' : 'text-slate-100'">Commenter:</strong> view + post comments &amp; @mentions</li>
        <li><strong :class="isLight ? 'text-slate-900' : 'text-slate-100'">Editor:</strong> full editing, AI Facilitator &amp; snapshots</li>
      </ul>
      <div class="flex gap-1.5">
        <select v-model="shareRole" aria-label="Share link role" class="flex-1 rounded-lg border px-2 py-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" :class="isLight ? 'border-slate-300 bg-slate-50 text-slate-900' : 'border-slate-700 bg-slate-950 text-slate-100'">
          <option value="viewer">Viewer</option>
          <option value="commenter">Commenter</option>
          <option value="editor">Editor</option>
        </select>
        <button :disabled="role !== 'owner'" class="rounded bg-indigo-600 px-3 py-1.5 font-medium text-white hover:bg-indigo-500 disabled:opacity-40" @click="generateShareLink">
          Create
        </button>
      </div>
      <p v-if="role !== 'owner'" class="text-[11px]" :class="isLight ? 'text-amber-700' : 'text-amber-300'">Only the board owner can create share links.</p>
      <div v-if="shareUrl" class="flex gap-1.5">
        <input :value="shareUrl" readonly aria-label="Share link URL" class="flex-1 rounded-lg border px-2 py-1.5 text-[11px]" :class="isLight ? 'border-slate-300 bg-slate-50 text-indigo-700' : 'border-slate-700 bg-slate-950 text-indigo-300'" />
        <button type="button" class="rounded px-2.5 py-1.5 text-[11px] font-medium" :class="isLight ? 'bg-slate-200 text-slate-800 hover:bg-slate-300' : 'bg-slate-800 text-slate-100 hover:bg-slate-700'" @click="copyShareUrl">
          Copy
        </button>
      </div>
    </div>
  </aside>
</template>