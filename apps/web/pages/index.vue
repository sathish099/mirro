<script setup lang="ts">
const config = useRuntimeConfig()
const apiBase = config.public.apiBase
const route = useRoute()
const router = useRouter()

const mode = ref<'login' | 'register'>('login')
const email = ref('')
const username = ref('')
const password = ref('')
const errorMsg = ref('')
const isSubmitting = ref(false)

const user = ref<{ id: string; email: string; username: string } | null>(null)
const sessionToken = ref<string>(
  import.meta.client ? localStorage.getItem('mirro_session_token') || '' : ''
)
const workspaces = ref<Array<{ id: string; name: string }>>([])
const boards = ref<Array<{ id: string; title: string; workspace_id: string; role?: string }>>([])
const notifications = ref<Array<{ id: string; board_id: string; body?: string; read_at?: string | null }>>([])
const newBoardTitle = ref('')

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token =
    sessionToken.value ||
    (import.meta.client ? localStorage.getItem('mirro_session_token') || '' : '')
  return {
    ...extra,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }
}

function clearSession() {
  sessionToken.value = ''
  user.value = null
  workspaces.value = []
  boards.value = []
  notifications.value = []
  if (import.meta.client) {
    localStorage.removeItem('mirro_session_token')
    localStorage.removeItem('mirro_user')
  }
}

async function submitAuth() {
  if (isSubmitting.value) return
  errorMsg.value = ''
  isSubmitting.value = true
  const endpoint = mode.value === 'register' ? '/api/auth/register' : '/api/auth/login'
  const payload = mode.value === 'register'
    ? { email: email.value, username: username.value, password: password.value }
    : { email: email.value, password: password.value }

  try {
    const res = await fetch(`${apiBase}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      errorMsg.value = data.error || 'Authentication failed'
      return
    }

    user.value = data.user
    localStorage.setItem('mirro_user', JSON.stringify(data.user))
    if (data.sessionToken) {
      sessionToken.value = data.sessionToken
      localStorage.setItem('mirro_session_token', data.sessionToken)
    }
    await loadWorkspaceData()
  } catch {
    errorMsg.value = 'Network error. Please try again.'
  } finally {
    isSubmitting.value = false
  }
}

function signOut() {
  localStorage.removeItem('mirro_user')
  user.value = null
  workspaces.value = []
  boards.value = []
  notifications.value = []
  errorMsg.value = ''
}

async function loadWorkspaceData() {
  if (!user.value) return
  try {
    const [wsRes, notifRes] = await Promise.all([
      fetch(`${apiBase}/api/workspaces`, { headers: authHeaders() }),
      fetch(`${apiBase}/api/notifications`, { headers: authHeaders() }),
    ])
    if (wsRes.status === 401 || notifRes.status === 401) {
      clearSession()
      errorMsg.value = 'Session expired. Please sign in again.'
      return
    }
    if (wsRes.ok) {
      const wsData = await wsRes.json()
      workspaces.value = wsData.workspaces || []
      boards.value = wsData.boards || []
    } else {
      errorMsg.value = 'Failed to load workspaces.'
    }
    if (notifRes.ok) {
      const nData = await notifRes.json()
      notifications.value = nData.notifications || []
    }
  } catch {
    errorMsg.value = 'Could not reach the server to load workspace data.'
  }
}

async function createBoard() {
  if (isSubmitting.value || !user.value || !workspaces.value[0] || !newBoardTitle.value.trim()) return
  errorMsg.value = ''
  isSubmitting.value = true
  try {
    const res = await fetch(`${apiBase}/api/workspaces/${workspaces.value[0].id}/boards`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ title: newBoardTitle.value.trim() }),
    })
    if (res.status === 401) {
      clearSession()
      errorMsg.value = 'Session expired. Please sign in again.'
      return
    }
    const created = await res.json().catch(() => ({}))
    if (!res.ok) {
      errorMsg.value = created.error || 'Failed to create board.'
      return
    }
    newBoardTitle.value = ''
    await router.push({
      path: `/boards/${created.boardId}`,
      query: { token: created.token, name: user.value.username, role: 'owner' },
    })
  } catch {
    errorMsg.value = 'Network error while creating board.'
  } finally {
    isSubmitting.value = false
  }
}

async function openBoard(boardId: string, role = 'editor') {
  if (!user.value) return
  errorMsg.value = ''
  try {
    const res = await fetch(`${apiBase}/api/boards/${boardId}/token`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ role }),
    })
    if (res.status === 401) {
      clearSession()
      errorMsg.value = 'Session expired. Please sign in again.'
      return
    }
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      errorMsg.value = data.error || 'Failed to open board.'
      return
    }
    await router.push({
      path: `/boards/${boardId}`,
      query: { token: data.token, name: user.value.username, role: data.role },
    })
  } catch {
    errorMsg.value = 'Network error while opening board.'
  }
}

async function markRead(id: string) {
  try {
    const res = await fetch(`${apiBase}/api/notifications/${id}/read`, {
      method: 'POST',
      headers: authHeaders(),
    })
    if (res.status === 401) {
      clearSession()
      errorMsg.value = 'Session expired. Please sign in again.'
      return
    }
    if (!res.ok) {
      errorMsg.value = 'Failed to mark notification as read.'
      return
    }
    await loadWorkspaceData()
  } catch {
    errorMsg.value = 'Network error while updating notification.'
  }
}

onMounted(async () => {
  const saved = localStorage.getItem('mirro_user')
  const savedToken = localStorage.getItem('mirro_session_token') || ''
  if (saved && savedToken) {
    try {
      user.value = JSON.parse(saved)
      sessionToken.value = savedToken
    } catch {
      clearSession()
    }
  } else if (saved && !savedToken) {
    clearSession()
  }

  const shareToken = route.query.share ? String(route.query.share) : ''
  if (shareToken) {
    try {
      const res = await fetch(`${apiBase}/api/share-links/${shareToken}/redeem`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: user.value?.id }),
      })
      if (res.ok) {
        const redeemed = await res.json()
        await router.replace({
          path: `/boards/${redeemed.boardId}`,
          query: { token: redeemed.token, name: user.value?.username || 'Guest', role: redeemed.role },
        })
        return
      }
      errorMsg.value = 'Share link is invalid or expired.'
    } catch {
      errorMsg.value = 'Network error while redeeming share link.'
    }
  }

  await loadWorkspaceData()
})
</script>

<template>
  <main class="min-h-screen bg-slate-950 p-6 text-slate-100">
    <div v-if="!user" class="mx-auto mt-16 max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6">
      <h1 class="text-xl font-semibold">Mirro Workspaces</h1>
      <p class="mt-1 text-xs text-slate-400">Sign in or register to manage boards, @mentions, and snapshots.</p>
      <div class="mt-4 flex gap-2 text-xs">
        <button type="button" :aria-pressed="mode === 'login'" class="flex-1 rounded-lg py-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" :class="mode === 'login' ? 'bg-indigo-600' : 'bg-slate-800'" @click="mode = 'login'">Login</button>
        <button type="button" :aria-pressed="mode === 'register'" class="flex-1 rounded-lg py-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" :class="mode === 'register' ? 'bg-indigo-600' : 'bg-slate-800'" @click="mode = 'register'">Register</button>
      </div>
      <form class="mt-4 space-y-3" @submit.prevent="submitAuth">
        <input v-model="email" type="email" required aria-label="Email" placeholder="Email" class="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" />
        <input v-if="mode === 'register'" v-model="username" required aria-label="Username" placeholder="Username (for @mentions)" class="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" />
        <input v-model="password" type="password" required aria-label="Password" placeholder="Password" class="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" />
        <p v-if="errorMsg" role="alert" class="text-xs text-rose-400">{{ errorMsg }}</p>
        <button type="submit" :disabled="isSubmitting" class="w-full rounded-lg bg-indigo-600 py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-50">
          {{ isSubmitting ? 'Please wait...' : 'Continue' }}
        </button>
      </form>
    </div>

    <div v-else class="mx-auto max-w-5xl space-y-6">
      <header class="flex items-center justify-between border-b border-slate-800 pb-4">
        <div>
          <h1 class="text-2xl font-semibold">{{ workspaces[0]?.name || 'Mirro Workspace' }}</h1>
          <p class="text-xs text-slate-400">Signed in as @{{ user.username }}</p>
        </div>
        <div class="flex flex-wrap gap-2">
          <input v-model="newBoardTitle" aria-label="New board title" placeholder="New board title..." class="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" />
          <button type="button" :disabled="isSubmitting || !workspaces[0] || !newBoardTitle.trim()" class="rounded-lg bg-indigo-600 px-4 py-1.5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-40" @click="createBoard">
            {{ isSubmitting ? 'Creating...' : 'Create Board' }}
          </button>
          <button type="button" class="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-300 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" @click="signOut">
            Sign out
          </button>
        </div>
      </header>

      <p v-if="errorMsg" role="alert" class="rounded-lg border border-rose-900 bg-rose-950/60 px-3 py-2 text-xs text-rose-300">
        {{ errorMsg }}
      </p>

      <section class="grid gap-6 md:grid-cols-3">
        <div class="space-y-2 md:col-span-2">
          <h2 class="text-sm font-semibold text-slate-300">Boards</h2>
          <p v-if="boards.length === 0" class="rounded-xl border border-dashed border-slate-800 p-4 text-xs text-slate-400">
            No boards yet. Create your first board above.
          </p>
          <div v-else class="grid gap-3 sm:grid-cols-2">
            <button
              v-for="b in boards"
              :key="b.id"
              class="rounded-xl border border-slate-800 bg-slate-900 p-4 text-left hover:border-indigo-500"
              @click="openBoard(b.id, b.role || 'owner')"
            >
              <div class="font-medium">{{ b.title }}</div>
              <div class="mt-1 text-xs text-slate-400">Role: {{ b.role || 'owner' }}</div>
            </button>
          </div>
        </div>

        <div class="space-y-2">
          <h2 class="text-sm font-semibold text-slate-300">Notifications</h2>
          <p v-if="notifications.length === 0" class="rounded-xl border border-dashed border-slate-800 p-4 text-xs text-slate-400">
            No notifications yet.
          </p>
          <div v-else class="space-y-2">
            <div v-for="n in notifications" :key="n.id" class="rounded-xl border border-slate-800 bg-slate-900 p-3 text-xs">
              <p class="text-slate-200">{{ n.body || 'Mentioned in a board comment' }}</p>
              <button v-if="!n.read_at" class="mt-2 text-[11px] text-indigo-400" @click="markRead(n.id)">Mark read</button>
            </div>
          </div>
        </div>
      </section>
    </div>
  </main>
</template>