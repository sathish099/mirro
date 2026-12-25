<script setup lang="ts">
const route = useRoute()
const boardId = computed(() => String(route.params.id || ''))
const token = computed(() => String(route.query.token || ''))
const userName = computed(() => String(route.query.name || 'Editor'))
const role = computed(() => String(route.query.role || 'editor'))
const selectedObjectId = ref<string | null>(null)
</script>

<template>
  <ClientOnly>
    <template v-if="boardId && token">
      <BoardCanvas
        :board-id="boardId"
        :token="token"
        :user-name="userName"
        :role="role"
        @select="selectedObjectId = $event"
      />
      <BoardCollaborationDrawer
        :board-id="boardId"
        :token="token"
        :role="role"
        :selected-object-id="selectedObjectId"
      />
    </template>
    <div v-else class="flex h-screen items-center justify-center bg-slate-950 text-sm text-slate-400">
      Provide ?token=... on /boards/:id to open Mirro.
    </div>
    <template #fallback>
      <div class="flex h-screen items-center justify-center bg-slate-950 text-sm text-slate-400">
        Loading canvas...
      </div>
    </template>
  </ClientOnly>
</template>