<script setup lang="ts">
type BoardRole = 'owner' | 'editor' | 'commenter' | 'viewer'

interface BoardJwtClaims {
  userId?: string
  boardId?: string
  role?: BoardRole
  exp?: number
}

const VALID_ROLES = new Set<BoardRole>(['owner', 'editor', 'commenter', 'viewer'])

function decodeJwtClaims(rawToken: string): BoardJwtClaims | null {
  try {
    const parts = rawToken.split('.')
    if (parts.length !== 3) return null
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
    const json = import.meta.client ? atob(padded) : Buffer.from(padded, 'base64').toString('utf8')
    const parsed = JSON.parse(json) as BoardJwtClaims
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

const route = useRoute()
const boardId = computed(() => String(route.params.id || ''))
const token = computed(() => String(route.query.token || ''))
const userName = computed(() => String(route.query.name || 'Guest'))
const selectedObjectId = ref<string | null>(null)
const theme = ref<'light' | 'dark'>('light')

// Single source of truth for UI role: JWT claims (never trust ?role= query param).
// Server still cryptographically verifies the JWT signature on every HTTP/WS request.
const claims = computed(() => decodeJwtClaims(token.value))
const isTokenExpired = computed(() =>
  typeof claims.value?.exp === 'number' && claims.value.exp * 1000 < Date.now()
)
const role = computed<BoardRole>(() => {
  const claimed = claims.value?.role
  return claimed && VALID_ROLES.has(claimed) ? claimed : 'viewer'
})
const hasValidAccess = computed(() =>
  Boolean(
    boardId.value &&
      token.value &&
      claims.value?.role &&
      VALID_ROLES.has(claims.value.role) &&
      claims.value.boardId === boardId.value &&
      !isTokenExpired.value
  )
)
</script>

<template>
  <ClientOnly>
    <template v-if="hasValidAccess">
      <BoardCanvas
        :board-id="boardId"
        :token="token"
        :user-name="userName"
        :role="role"
        @select="selectedObjectId = $event"
        @theme-change="theme = $event"
      />
      <BoardCollaborationDrawer
        :board-id="boardId"
        :token="token"
        :role="role"
        :selected-object-id="selectedObjectId"
        :theme="theme"
      />
    </template>
    <div v-else class="flex h-screen items-center justify-center bg-slate-50 p-6 text-slate-800">
      <div class="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-lg">
        <h1 class="text-base font-semibold text-slate-900">
          {{ isTokenExpired ? 'Session expired' : 'Sign in required' }}
        </h1>
        <p class="mt-1.5 text-xs text-slate-500">
          {{
            isTokenExpired
              ? 'Your board access link has expired. Please sign in again to continue.'
              : 'You need a valid board access token to view or edit this board.'
          }}
        </p>
        <NuxtLink
          to="/"
          class="mt-4 inline-block rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
        >
          Go to Sign In
        </NuxtLink>
      </div>
    </div>
    <template #fallback>
      <div class="flex h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
        Loading canvas...
      </div>
    </template>
  </ClientOnly>
</template>
