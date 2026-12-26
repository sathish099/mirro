<script setup lang="ts">
import { useBoardYjs, type BoardObject, type BoardObjectType } from '~/composables/useBoardYjs'

const props = defineProps<{
  boardId: string
  token: string
  userName: string
  role?: string
}>()

const emit = defineEmits<{
  (e: 'select', id: string | null): void
  (e: 'theme-change', theme: 'light' | 'dark'): void
}>()

const config = useRuntimeConfig()
const apiBase = config.public.apiBase
const board = useBoardYjs({
  boardId: props.boardId,
  token: props.token,
  wsBaseUrl: config.public.wsUrl,
  userName: props.userName,
  role: props.role,
})

const viewportRef = ref<HTMLElement | null>(null)
const viewportSize = reactive({ width: 1280, height: 800 })
let resizeObserver: ResizeObserver | null = null
let moveRafId: number | null = null
let pendingPointer: { clientX: number; clientY: number } | null = null
let aiPollTimer: ReturnType<typeof setTimeout> | null = null

const pan = reactive({ x: 0, y: 0 })
const zoom = ref(1)
const activeTool = ref<'select' | BoardObjectType>('select')
const selectedId = ref<string | null>(null)
const editingId = ref<string | null>(null)
const connectorSourceId = ref<string | null>(null)
const roleMenuOpen = ref(false)
const theme = ref<'light' | 'dark'>(
  import.meta.client && localStorage.getItem('mirro_theme') === 'dark' ? 'dark' : 'light'
)
const isLight = computed(() => theme.value === 'light')

function toggleTheme() {
  theme.value = isLight.value ? 'dark' : 'light'
  if (import.meta.client) {
    localStorage.setItem('mirro_theme', theme.value)
  }
  emit('theme-change', theme.value)
}

onMounted(() => {
  emit('theme-change', theme.value)
})

const normalizedRole = computed(() => (props.role || 'viewer').toLowerCase())
const roleLabel = computed(() => {
  switch (normalizedRole.value) {
    case 'owner':
      return 'Owner'
    case 'editor':
      return 'Editor'
    case 'commenter':
      return 'Commenter'
    default:
      return 'Viewer'
  }
})
const rolePermissions = computed(() => [
  { label: 'View board & live cursors', allowed: true },
  { label: 'Post comments & @mentions', allowed: ['owner', 'editor', 'commenter'].includes(normalizedRole.value) },
  { label: 'Create, edit & move objects', allowed: ['owner', 'editor'].includes(normalizedRole.value) },
  { label: 'Run AI Facilitator & undo', allowed: ['owner', 'editor'].includes(normalizedRole.value) },
  { label: 'Save & restore snapshots', allowed: ['owner', 'editor'].includes(normalizedRole.value) },
  { label: 'Create share links', allowed: normalizedRole.value === 'owner' },
])

// AI Facilitator state
const aiMenuOpen = ref(false)
const aiPrompt = ref('')
const aiJob = ref<{ id: string; type: 'cluster' | 'diagram' | 'summary'; status: string; progress: number } | null>(null)
const aiError = ref('')

const COLOR_SWATCHES = ['#fef08a', '#fed7aa', '#fbcfe8', '#ddd6fe', '#bae6fd', '#bbf7d0', '#e2e8f0', '#1e293b'] as const
const TOOL_ITEMS: Array<{ id: 'select' | BoardObjectType; label: string; glyph: string; key: string }> = [
  { id: 'select', label: 'Select (V)', glyph: '↖', key: 'v' },
  { id: 'sticky', label: 'Sticky note (N)', glyph: '▤', key: 'n' },
  { id: 'rect', label: 'Rectangle (R)', glyph: '▭', key: 'r' },
  { id: 'ellipse', label: 'Ellipse (O)', glyph: '◯', key: 'o' },
  { id: 'text', label: 'Text (T)', glyph: 'T', key: 't' },
  { id: 'connector', label: 'Connector (C)', glyph: '↗', key: 'c' },
  { id: 'frame', label: 'Frame (F)', glyph: '⌗', key: 'f' },
]

watch(selectedId, (id) => {
  emit('select', id)
})

const canEdit = computed(() => {
  const r = (props.role || 'viewer').toLowerCase()
  return r === 'owner' || r === 'editor'
})

const selectedObject = computed(() =>
  selectedId.value ? board.objects.value[selectedId.value] ?? null : null
)

const selectionBarStyle = computed(() => {
  const obj = selectedObject.value
  if (!obj || obj.type === 'connector') return null
  const left = obj.x * zoom.value + pan.x + (obj.w * zoom.value) / 2
  const top = obj.y * zoom.value + pan.y - 12
  return {
    left: `${Math.max(120, Math.min(viewportSize.width - 120, left))}px`,
    top: `${Math.max(64, top)}px`,
  }
})

type DragState =
  | { mode: 'pan'; startX: number; startY: number; origX: number; origY: number }
  | { mode: 'move'; id: string; startX: number; startY: number; origX: number; origY: number }
  | { mode: 'resize'; id: string; startX: number; startY: number; origW: number; origH: number }
  | null

let dragState: DragState = null

const objectList = computed(() => Object.values(board.objects.value))

// Viewport culling so 2,000+ objects stay smooth during pan/zoom
const visibleObjects = computed(() => {
  const width = viewportSize.width
  const height = viewportSize.height
  const margin = 240
  const minX = (-pan.x - margin) / zoom.value
  const minY = (-pan.y - margin) / zoom.value
  const maxX = (width - pan.x + margin) / zoom.value
  const maxY = (height - pan.y + margin) / zoom.value

  return objectList.value.filter((obj) => {
    if (obj.type === 'connector') {
      const { x1, y1, x2, y2 } = connectorEndpoints(obj)
      return (
        Math.max(x1, x2) >= minX &&
        Math.min(x1, x2) <= maxX &&
        Math.max(y1, y2) >= minY &&
        Math.min(y1, y2) <= maxY
      )
    }
    return obj.x + obj.w >= minX && obj.x <= maxX && obj.y + obj.h >= minY && obj.y <= maxY
  })
})

function screenToWorld(clientX: number, clientY: number) {
  const rect = viewportRef.value?.getBoundingClientRect()
  const sx = clientX - (rect?.left ?? 0)
  const sy = clientY - (rect?.top ?? 0)
  return {
    x: (sx - pan.x) / zoom.value,
    y: (sy - pan.y) / zoom.value,
  }
}

function defaultSize(type: BoardObjectType) {
  switch (type) {
    case 'sticky':
      return { w: 180, h: 140, fill: '#fef08a', text: '' }
    case 'frame':
      return { w: 460, h: 320, fill: 'rgba(226,232,240,0.45)', text: '' }
    case 'ellipse':
      return { w: 150, h: 110, fill: '#dbeafe', text: '' }
    case 'text':
      return { w: 200, h: 48, fill: 'transparent', text: '' }
    case 'connector':
      return { w: 160, h: 40, fill: 'transparent', text: '' }
    default:
      return { w: 160, h: 110, fill: '#e2e8f0', text: '' }
  }
}

function placeholderFor(type: BoardObjectType): string {
  switch (type) {
    case 'sticky':
      return 'Write a note...'
    case 'frame':
      return 'Frame title...'
    case 'text':
      return 'Type something...'
    default:
      return ''
  }
}

function isDarkHex(fill?: string): boolean {
  if (!fill || !fill.startsWith('#')) return false
  const hex = fill.slice(1)
  if (hex.length !== 6) return false
  const r = parseInt(hex.slice(0, 2), 16)
  const g = parseInt(hex.slice(2, 4), 16)
  const b = parseInt(hex.slice(4, 6), 16)
  return (0.299 * r + 0.587 * g + 0.114 * b) < 145
}

function objectTextColor(obj: BoardObject): string {
  if (obj.type === 'text') return isLight.value ? '#0f172a' : '#f8fafc'
  if (obj.type === 'frame') return isLight.value ? '#334155' : '#e2e8f0'
  if (obj.fill?.startsWith('rgba(') && !isLight.value) return '#e2e8f0'
  return isDarkHex(obj.fill) ? '#f8fafc' : '#0f172a'
}

function objectBackground(obj: BoardObject): string {
  if (obj.type === 'frame') {
    return isLight.value ? 'rgba(241, 245, 249, 0.72)' : 'rgba(30, 41, 59, 0.55)'
  }
  return obj.fill || '#fef08a'
}

function onCanvasPointerDown(e: PointerEvent) {
  aiMenuOpen.value = false
  roleMenuOpen.value = false
  const world = screenToWorld(e.clientX, e.clientY)

  if (!canEdit.value || e.button === 1 || e.shiftKey || activeTool.value === 'select') {
    selectedId.value = null
    editingId.value = null
    dragState = { mode: 'pan', startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y }
    return
  }

  if (activeTool.value === 'connector') return

  const preset = defaultSize(activeTool.value)
  const id = board.createObject({
    type: activeTool.value,
    x: Math.round(world.x - preset.w / 2),
    y: Math.round(world.y - preset.h / 2),
    w: preset.w,
    h: preset.h,
    text: preset.text,
    fill: preset.fill,
  })
  selectedId.value = id
  const createdType = activeTool.value
  activeTool.value = 'select'
  if (createdType === 'sticky' || createdType === 'text' || createdType === 'frame') {
    focusObjectTextarea(id)
  }
}

function focusObjectTextarea(id: string) {
  editingId.value = id
  nextTick(() => {
    const el = viewportRef.value?.querySelector(`[data-object-id="${id}"] textarea`) as HTMLTextAreaElement | null
    el?.focus()
    if (el) {
      const len = el.value.length
      el.setSelectionRange(len, len)
    }
  })
}

function startEditing(id: string) {
  if (!canEdit.value) return
  focusObjectTextarea(id)
}

function onObjectPointerDown(e: PointerEvent, obj: BoardObject) {
  e.stopPropagation()
  aiMenuOpen.value = false

  if (!canEdit.value) {
    selectedId.value = obj.id
    return
  }

  if (activeTool.value === 'connector') {
    if (!connectorSourceId.value) {
      connectorSourceId.value = obj.id
      return
    }
    if (connectorSourceId.value !== obj.id) {
      const from = board.objects.value[connectorSourceId.value]
      board.createObject({
        type: 'connector',
        x: from ? from.x + from.w / 2 : obj.x,
        y: from ? from.y + from.h / 2 : obj.y,
        w: Math.max(40, Math.abs(obj.x - (from?.x ?? obj.x))),
        h: Math.max(40, Math.abs(obj.y - (from?.y ?? obj.y))),
        text: '',
        fromId: connectorSourceId.value,
        toId: obj.id,
      })
    }
    connectorSourceId.value = null
    activeTool.value = 'select'
    return
  }

  if (editingId.value === obj.id) return

  e.preventDefault()
  selectedId.value = obj.id
  if (editingId.value && editingId.value !== obj.id) {
    editingId.value = null
  }
  dragState = {
    mode: 'move',
    id: obj.id,
    startX: e.clientX,
    startY: e.clientY,
    origX: obj.x,
    origY: obj.y,
  }
}

function onResizePointerDown(e: PointerEvent, obj: BoardObject) {
  if (!canEdit.value) return
  e.stopPropagation()
  dragState = {
    mode: 'resize',
    id: obj.id,
    startX: e.clientX,
    startY: e.clientY,
    origW: obj.w,
    origH: obj.h,
  }
}

function flushDragMove() {
  moveRafId = null
  if (!dragState || !pendingPointer) return
  const { clientX, clientY } = pendingPointer
  pendingPointer = null
  if (dragState.mode === 'pan') {
    pan.x = dragState.origX + (clientX - dragState.startX)
    pan.y = dragState.origY + (clientY - dragState.startY)
  } else if (dragState.mode === 'move') {
    board.updateObject(dragState.id, {
      x: Math.round(dragState.origX + (clientX - dragState.startX) / zoom.value),
      y: Math.round(dragState.origY + (clientY - dragState.startY) / zoom.value),
    })
  } else if (dragState.mode === 'resize') {
    board.updateObject(dragState.id, {
      w: Math.max(48, Math.round(dragState.origW + (clientX - dragState.startX) / zoom.value)),
      h: Math.max(36, Math.round(dragState.origH + (clientY - dragState.startY) / zoom.value)),
    })
  }
}

function onWindowPointerMove(e: PointerEvent) {
  const world = screenToWorld(e.clientX, e.clientY)
  board.setCursor(world.x, world.y)

  if (!dragState) return
  pendingPointer = { clientX: e.clientX, clientY: e.clientY }
  if (moveRafId === null) {
    moveRafId = requestAnimationFrame(flushDragMove)
  }
}

function onWindowPointerUp() {
  if (moveRafId !== null) {
    cancelAnimationFrame(moveRafId)
    flushDragMove()
  }
  dragState = null
}

function setZoom(next: number) {
  const clamped = Math.min(3, Math.max(0.15, Number(next.toFixed(2))))
  const cx = viewportSize.width / 2
  const cy = viewportSize.height / 2
  const worldX = (cx - pan.x) / zoom.value
  const worldY = (cy - pan.y) / zoom.value
  zoom.value = clamped
  pan.x = cx - worldX * clamped
  pan.y = cy - worldY * clamped
}

function resetZoom() {
  setZoom(1)
}

function fitToContent() {
  const items = objectList.value.filter((o) => o.type !== 'connector')
  if (items.length === 0) {
    pan.x = 0
    pan.y = 0
    zoom.value = 1
    return
  }
  const minX = Math.min(...items.map((o) => o.x))
  const minY = Math.min(...items.map((o) => o.y))
  const maxX = Math.max(...items.map((o) => o.x + o.w))
  const maxY = Math.max(...items.map((o) => o.y + o.h))
  const contentW = Math.max(100, maxX - minX)
  const contentH = Math.max(100, maxY - minY)
  const pad = 96
  const nextZoom = Math.min(
    1.5,
    Math.max(0.15, Math.min((viewportSize.width - pad * 2) / contentW, (viewportSize.height - pad * 2) / contentH))
  )
  zoom.value = Number(nextZoom.toFixed(2))
  pan.x = Math.round(viewportSize.width / 2 - (minX + contentW / 2) * zoom.value)
  pan.y = Math.round(viewportSize.height / 2 - (minY + contentH / 2) * zoom.value)
}

function onWheel(e: WheelEvent) {
  e.preventDefault()
  const factor = e.deltaY < 0 ? 1.1 : 0.9
  const nextZoom = Math.min(3, Math.max(0.15, Number((zoom.value * factor).toFixed(2))))
  const worldBefore = screenToWorld(e.clientX, e.clientY)
  zoom.value = nextZoom
  const rect = viewportRef.value?.getBoundingClientRect()
  const sx = e.clientX - (rect?.left ?? 0)
  const sy = e.clientY - (rect?.top ?? 0)
  pan.x = sx - worldBefore.x * zoom.value
  pan.y = sy - worldBefore.y * zoom.value
}

function isEditableTarget(el: Element | null): boolean {
  if (!el) return false
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (el as HTMLElement).isContentEditable
}

function onKeyDown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    aiMenuOpen.value = false
    roleMenuOpen.value = false
    connectorSourceId.value = null
    activeTool.value = 'select'
    editingId.value = null
    selectedId.value = null
    return
  }

  if (!canEdit.value) return
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
    if (isEditableTarget(document.activeElement)) return
    e.preventDefault()
    if (e.shiftKey) board.redo()
    else board.undo()
  } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') {
    if (selectedId.value && !isEditableTarget(document.activeElement)) {
      e.preventDefault()
      duplicateSelected()
    }
  } else if (e.key === 'Delete' || e.key === 'Backspace') {
    if (selectedId.value && !isEditableTarget(document.activeElement)) {
      board.deleteObject(selectedId.value)
      selectedId.value = null
    }
  } else if (e.key === 'Enter' && selectedId.value && !isEditableTarget(document.activeElement)) {
    e.preventDefault()
    focusObjectTextarea(selectedId.value)
  } else if (
    !selectedId.value &&
    !isEditableTarget(document.activeElement) &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.altKey
  ) {
    const matched = TOOL_ITEMS.find((t) => t.key === e.key.toLowerCase())
    if (matched) {
      activeTool.value = matched.id
      connectorSourceId.value = null
    }
  } else if (
    selectedId.value &&
    !isEditableTarget(document.activeElement) &&
    e.key.length === 1 &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.altKey
  ) {
    // Miro-style: typing while an object is selected immediately enters edit mode
    focusObjectTextarea(selectedId.value)
  }
}

function duplicateSelected() {
  if (!canEdit.value || !selectedObject.value) return
  const src = selectedObject.value
  const newId = board.createObject({
    type: src.type,
    x: src.x + 28,
    y: src.y + 28,
    w: src.w,
    h: src.h,
    text: src.text,
    fill: src.fill,
    fontSize: src.fontSize,
    bold: src.bold,
  })
  selectedId.value = newId
}

function adjustFontSize(delta: number) {
  if (!canEdit.value || !selectedObject.value) return
  const current = selectedObject.value.fontSize || (selectedObject.value.type === 'text' ? 18 : 14)
  const next = Math.min(40, Math.max(11, current + delta))
  board.updateObject(selectedObject.value.id, { fontSize: next })
}

function toggleBold() {
  if (!canEdit.value || !selectedObject.value) return
  board.updateObject(selectedObject.value.id, { bold: !selectedObject.value.bold })
}

function selectConnector(id: string) {
  selectedId.value = id
  editingId.value = null
}

function deleteSelected() {
  if (!canEdit.value || !selectedId.value) return
  board.deleteObject(selectedId.value)
  selectedId.value = null
}

function setSelectedColor(fill: string) {
  if (!canEdit.value || !selectedId.value) return
  board.updateObject(selectedId.value, { fill })
}

function initials(name: string): string {
  return name
    .split(/[\s-_]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || '')
    .join('') || '?'
}

function clearAiPoll() {
  if (aiPollTimer) {
    clearTimeout(aiPollTimer)
    aiPollTimer = null
  }
}

async function pollAiJob(jobId: string, type: 'cluster' | 'diagram' | 'summary') {
  try {
    const res = await fetch(`${apiBase}/api/boards/${props.boardId}/ai-jobs/${encodeURIComponent(jobId)}`, {
      headers: { Authorization: `Bearer ${props.token}` },
    })
    if (!res.ok) {
      aiError.value = 'Failed to check AI job status.'
      return
    }
    const data = await res.json()
    const job = data.job
    if (!job) return
    aiJob.value = { id: job.id, type, status: job.status, progress: Number(job.progress ?? 0) }
    if (job.status === 'queued' || job.status === 'running') {
      aiPollTimer = setTimeout(() => void pollAiJob(jobId, type), 800)
    } else if (job.status === 'failed') {
      aiError.value = 'AI job failed. Please try again.'
    } else {
      aiPollTimer = setTimeout(() => {
        if (aiJob.value?.id === jobId) aiJob.value = null
      }, 2500)
    }
  } catch {
    aiError.value = 'Network error polling AI job.'
  }
}

async function triggerAiJob(type: 'cluster' | 'diagram' | 'summary') {
  if (!canEdit.value) return
  clearAiPoll()
  aiError.value = ''
  aiJob.value = { id: 'pending', type, status: 'queued', progress: 5 }
  try {
    const res = await fetch(`${apiBase}/api/boards/${props.boardId}/ai-jobs`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${props.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        type,
        ...(aiPrompt.value.trim() ? { prompt: aiPrompt.value.trim() } : {}),
      }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !data.jobId) {
      aiJob.value = null
      aiError.value = data.error || 'Failed to start AI job.'
      return
    }
    aiJob.value = { id: data.jobId, type, status: data.status || 'queued', progress: Number(data.progress ?? 0) }
    aiMenuOpen.value = false
    aiPollTimer = setTimeout(() => void pollAiJob(data.jobId, type), 500)
  } catch {
    aiJob.value = null
    aiError.value = 'Network error starting AI job.'
  }
}

function connectorEndpoints(obj: BoardObject) {
  const from = obj.fromId ? board.objects.value[obj.fromId] : undefined
  const to = obj.toId ? board.objects.value[obj.toId] : undefined
  const x1 = from ? from.x + from.w / 2 : obj.x
  const y1 = from ? from.y + from.h / 2 : obj.y
  const x2 = to ? to.x + to.w / 2 : obj.x + obj.w
  const y2 = to ? to.y + to.h / 2 : obj.y + obj.h
  return { x1, y1, x2, y2 }
}

onMounted(() => {
  if (viewportRef.value) {
    viewportSize.width = viewportRef.value.clientWidth || 1280
    viewportSize.height = viewportRef.value.clientHeight || 800
    resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      viewportSize.width = entry.contentRect.width || 1280
      viewportSize.height = entry.contentRect.height || 800
    })
    resizeObserver.observe(viewportRef.value)
  }
  window.addEventListener('pointermove', onWindowPointerMove)
  window.addEventListener('pointerup', onWindowPointerUp)
  window.addEventListener('pointercancel', onWindowPointerUp)
  window.addEventListener('keydown', onKeyDown)
})

onBeforeUnmount(() => {
  clearAiPoll()
  if (moveRafId !== null) {
    cancelAnimationFrame(moveRafId)
    moveRafId = null
  }
  resizeObserver?.disconnect()
  resizeObserver = null
  window.removeEventListener('pointermove', onWindowPointerMove)
  window.removeEventListener('pointerup', onWindowPointerUp)
  window.removeEventListener('pointercancel', onWindowPointerUp)
  window.removeEventListener('keydown', onKeyDown)
  board.destroy()
})
</script>

<template>
  <div
    class="relative h-screen w-screen overflow-hidden select-none transition-colors"
    :class="isLight ? 'bg-slate-50 text-slate-900' : 'bg-slate-950 text-slate-100'"
  >
    <!-- Top-Left Board Header -->
    <header
      class="fixed top-3 left-3 z-20 flex items-center gap-2 rounded-xl border px-3 py-1.5 shadow-lg backdrop-blur"
      :class="isLight ? 'border-slate-200 bg-white/95' : 'border-slate-700/90 bg-slate-900/95'"
    >
      <NuxtLink
        to="/"
        title="Back to workspaces"
        class="flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-sm font-semibold tracking-tight focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
        :class="isLight ? 'text-slate-900 hover:bg-slate-100' : 'text-white hover:bg-slate-800'"
      >
        <span class="inline-block h-2.5 w-2.5 rounded-sm bg-indigo-600" aria-hidden="true" />
        Mirro
      </NuxtLink>
      <span class="h-4 w-px" :class="isLight ? 'bg-slate-200' : 'bg-slate-700'" aria-hidden="true" />
      <span class="hidden text-xs text-slate-400 sm:inline">#{{ props.boardId.slice(0, 8) }}</span>
      <span
        role="status"
        aria-live="polite"
        class="rounded-full px-2 py-0.5 text-[11px] font-semibold"
        :class="
          board.status.value === 'connected'
            ? (isLight ? 'bg-emerald-50 text-emerald-700' : 'bg-emerald-950 text-emerald-300')
            : board.status.value === 'offline'
              ? (isLight ? 'bg-rose-50 text-rose-700' : 'bg-rose-950 text-rose-300')
              : (isLight ? 'bg-amber-50 text-amber-700' : 'bg-amber-950 text-amber-300')
        "
      >
        {{ board.status.value }}
      </span>
      <button
        type="button"
        title="View role permissions"
        :aria-expanded="roleMenuOpen"
        class="rounded-full px-2 py-0.5 text-[11px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
        :class="
          isLight
            ? 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
            : 'bg-slate-800 text-indigo-300 hover:bg-slate-700'
        "
        @click="roleMenuOpen = !roleMenuOpen"
      >
        {{ roleLabel }}
      </button>
      <button
        type="button"
        :aria-label="isLight ? 'Switch to dark theme' : 'Switch to light theme'"
        :title="isLight ? 'Switch to dark theme' : 'Switch to light theme'"
        class="rounded-md px-1.5 py-0.5 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
        :class="isLight ? 'text-slate-600 hover:bg-slate-100' : 'text-slate-300 hover:bg-slate-800'"
        @click="toggleTheme"
      >
        {{ isLight ? '🌙' : '☀️' }}
      </button>
    </header>

    <!-- Role & Permissions Popover -->
    <div
      v-if="roleMenuOpen"
      class="fixed top-14 left-3 z-30 w-64 rounded-xl border p-3 text-xs shadow-2xl backdrop-blur"
      :class="isLight ? 'border-slate-200 bg-white/95 text-slate-800' : 'border-slate-700 bg-slate-900/95 text-slate-100'"
    >
      <div class="mb-2 flex items-center justify-between">
        <span class="font-semibold">Your role: {{ roleLabel }}</span>
        <button type="button" aria-label="Close role menu" class="text-slate-400 hover:text-slate-600" @click="roleMenuOpen = false">&times;</button>
      </div>
      <ul class="space-y-1">
        <li v-for="perm in rolePermissions" :key="perm.label" class="flex items-center gap-1.5">
          <span :class="perm.allowed ? 'text-emerald-600' : 'text-slate-400'">{{ perm.allowed ? '✓' : '✕' }}</span>
          <span :class="perm.allowed ? '' : 'text-slate-400 line-through'">{{ perm.label }}</span>
        </li>
      </ul>
      <p class="mt-2 border-t pt-2 text-[11px] text-slate-500" :class="isLight ? 'border-slate-200' : 'border-slate-800'">
        Roles are assigned when you create a board (Owner) or redeem a share link from the Share tab.
      </p>
    </div>

    <!-- Top-Right Presence Avatars -->
    <div v-if="board.cursors.value.length > 0" class="fixed top-3 right-24 z-20 flex items-center -space-x-1.5 rounded-xl border border-slate-700/90 bg-slate-900/95 px-2.5 py-1.5 shadow-xl backdrop-blur" aria-label="Active collaborators">
      <div
        v-for="cursor in board.cursors.value.slice(0, 6)"
        :key="`avatar-${cursor.clientId}`"
        :title="`${cursor.name} (${cursor.role})`"
        class="flex h-6 w-6 items-center justify-center rounded-full border-2 border-slate-900 text-[10px] font-bold text-white"
        :style="{ backgroundColor: cursor.color }"
      >
        {{ initials(cursor.name) }}
      </div>
      <span v-if="board.cursors.value.length > 6" class="pl-2 text-[11px] text-slate-300">
        +{{ board.cursors.value.length - 6 }}
      </span>
    </div>

    <!-- Left Vertical Tool Rail (Miro-style) -->
    <div
      role="toolbar"
      aria-label="Board tools"
      aria-orientation="vertical"
      class="fixed top-1/2 left-3 z-20 flex -translate-y-1/2 flex-col items-center gap-1 rounded-xl border p-1.5 shadow-lg backdrop-blur"
      :class="isLight ? 'border-slate-200 bg-white/95' : 'border-slate-700/90 bg-slate-900/95'"
    >
      <button
        v-for="tool in TOOL_ITEMS"
        :key="tool.id"
        type="button"
        :title="tool.label"
        :aria-label="tool.label"
        :aria-pressed="activeTool === tool.id"
        :disabled="!canEdit && tool.id !== 'select'"
        class="flex h-9 w-9 items-center justify-center rounded-lg text-sm font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-35"
        :class="
          activeTool === tool.id
            ? 'bg-indigo-600 text-white shadow'
            : isLight
              ? 'text-slate-700 hover:bg-slate-100'
              : 'text-slate-300 hover:bg-slate-800'
        "
        @click="activeTool = tool.id; connectorSourceId = null"
      >
        {{ tool.glyph }}
      </button>

      <span class="my-1 h-px w-6" :class="isLight ? 'bg-slate-200' : 'bg-slate-700'" aria-hidden="true" />

      <button
        type="button"
        title="Undo (Ctrl+Z)"
        aria-label="Undo"
        :disabled="!canEdit || !board.canUndo.value"
        class="flex h-8 w-9 items-center justify-center rounded-lg text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-35"
        :class="isLight ? 'text-slate-700 hover:bg-slate-100' : 'text-slate-300 hover:bg-slate-800'"
        @click="board.undo()"
      >
        ↶
      </button>
      <button
        type="button"
        title="Redo (Ctrl+Shift+Z)"
        aria-label="Redo"
        :disabled="!canEdit || !board.canRedo.value"
        class="flex h-8 w-9 items-center justify-center rounded-lg text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-35"
        :class="isLight ? 'text-slate-700 hover:bg-slate-100' : 'text-slate-300 hover:bg-slate-800'"
        @click="board.redo()"
      >
        ↷
      </button>

      <template v-if="canEdit">
        <span class="my-1 h-px w-6" :class="isLight ? 'bg-slate-200' : 'bg-slate-700'" aria-hidden="true" />
        <button
          type="button"
          title="AI Facilitator"
          aria-label="AI Facilitator"
          :aria-expanded="aiMenuOpen"
          class="flex h-9 w-9 items-center justify-center rounded-lg text-xs font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
          :class="
            aiMenuOpen
              ? 'bg-violet-600 text-white'
              : isLight
                ? 'bg-violet-100 text-violet-700 hover:bg-violet-200'
                : 'bg-violet-950/90 text-violet-200 hover:bg-violet-800/80'
          "
          @click="aiMenuOpen = !aiMenuOpen"
        >
          AI
        </button>
      </template>
    </div>

    <!-- AI Facilitator Popover -->
    <div
      v-if="canEdit && aiMenuOpen"
      class="fixed bottom-20 left-16 z-30 w-64 space-y-2 rounded-xl border p-3 shadow-2xl backdrop-blur"
      :class="isLight ? 'border-slate-200 bg-white/95 text-slate-800' : 'border-violet-700/70 bg-slate-900/95 text-slate-100'"
    >
      <div class="flex items-center justify-between">
        <span class="text-xs font-semibold" :class="isLight ? 'text-violet-700' : 'text-violet-200'">AI Facilitator</span>
        <button type="button" aria-label="Close AI menu" class="text-xs text-slate-400 hover:text-slate-600" @click="aiMenuOpen = false">&times;</button>
      </div>
      <input
        v-model="aiPrompt"
        type="text"
        aria-label="AI prompt"
        placeholder="Optional prompt (e.g. URL shortener)"
        class="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
        :class="isLight ? 'border-slate-300 bg-slate-50 text-slate-900 placeholder:text-slate-400' : 'border-slate-700 bg-slate-950 text-slate-100 placeholder:text-slate-500'"
      />
      <div class="grid gap-1.5 text-xs">
        <button
          type="button"
          class="rounded-lg px-2.5 py-1.5 text-left font-medium transition"
          :class="isLight ? 'bg-slate-100 text-slate-800 hover:bg-violet-100 hover:text-violet-800' : 'bg-slate-800 text-slate-100 hover:bg-violet-700/60'"
          @click="triggerAiJob('cluster')"
        >
          Cluster stickies
        </button>
        <button
          type="button"
          class="rounded-lg px-2.5 py-1.5 text-left font-medium transition"
          :class="isLight ? 'bg-slate-100 text-slate-800 hover:bg-violet-100 hover:text-violet-800' : 'bg-slate-800 text-slate-100 hover:bg-violet-700/60'"
          @click="triggerAiJob('diagram')"
        >
          Generate diagram
        </button>
        <button
          type="button"
          class="rounded-lg px-2.5 py-1.5 text-left font-medium transition"
          :class="isLight ? 'bg-slate-100 text-slate-800 hover:bg-violet-100 hover:text-violet-800' : 'bg-slate-800 text-slate-100 hover:bg-violet-700/60'"
          @click="triggerAiJob('summary')"
        >
          Summarize board
        </button>
        <button
          v-if="board.canUndoAi.value"
          type="button"
          class="mt-1 rounded-lg border px-2.5 py-1.5 text-left font-medium transition"
          :class="isLight ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100' : 'border-amber-600/60 bg-amber-950/60 text-amber-200 hover:bg-amber-900/60'"
          @click="board.undoAiEdit()"
        >
          Undo last AI edit
        </button>
      </div>
    </div>

    <!-- AI Progress Toast -->
    <div
      v-if="aiJob || aiError"
      role="status"
      aria-live="polite"
      class="fixed bottom-16 left-1/2 z-30 w-72 -translate-x-1/2 rounded-xl border px-3 py-2 text-xs shadow-2xl backdrop-blur"
      :class="
        aiError
          ? (isLight ? 'border-rose-300 bg-rose-50 text-rose-700' : 'border-rose-700 bg-slate-900/95 text-rose-300')
          : (isLight ? 'border-violet-300 bg-white/95 text-violet-900' : 'border-violet-700/70 bg-slate-900/95 text-violet-100')
      "
    >
      <template v-if="aiError">{{ aiError }}</template>
      <template v-else-if="aiJob">
        <div class="flex items-center justify-between">
          <span class="font-medium capitalize">AI {{ aiJob.type }} — {{ aiJob.status }}</span>
          <div class="flex items-center gap-2">
            <button
              v-if="canEdit && aiJob.status === 'completed' && board.canUndoAi.value"
              type="button"
              class="rounded bg-amber-900/80 px-1.5 py-0.5 text-[10px] font-medium text-amber-200 hover:bg-amber-800"
              @click="board.undoAiEdit(); aiJob = null"
            >
              Undo
            </button>
            <span>{{ aiJob.progress }}%</span>
          </div>
        </div>
        <div class="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
          <div class="h-full rounded-full bg-violet-500 transition-all duration-300" :style="{ width: `${aiJob.progress}%` }" />
        </div>
      </template>
    </div>

    <!-- Contextual Selection Bar (Colors + Typography + Duplicate + Delete) -->
    <div
      v-if="canEdit && selectedObject && selectionBarStyle"
      class="fixed z-30 flex -translate-x-1/2 -translate-y-full items-center gap-1 rounded-xl border px-2.5 py-1.5 shadow-xl backdrop-blur"
      :class="isLight ? 'border-slate-200 bg-white/95 text-slate-700' : 'border-slate-700 bg-slate-900/95 text-slate-200'"
      :style="selectionBarStyle"
      @pointerdown.stop
    >
      <button
        v-for="color in COLOR_SWATCHES"
        :key="color"
        type="button"
        :aria-label="`Set color ${color}`"
        class="h-4 w-4 rounded-full border transition hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
        :class="[
          isLight ? 'border-slate-300' : 'border-white/40',
          selectedObject.fill === color ? 'ring-2 ring-indigo-500 ring-offset-1' : '',
        ]"
        :style="{ backgroundColor: color }"
        @click="setSelectedColor(color)"
      />
      <span class="mx-0.5 h-4 w-px" :class="isLight ? 'bg-slate-200' : 'bg-slate-700'" aria-hidden="true" />
      <button
        type="button"
        aria-label="Decrease font size"
        title="Smaller text"
        class="rounded px-1.5 py-0.5 text-[11px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
        :class="isLight ? 'hover:bg-slate-100' : 'hover:bg-slate-700'"
        @click="adjustFontSize(-2)"
      >
        A-
      </button>
      <button
        type="button"
        aria-label="Increase font size"
        title="Larger text"
        class="rounded px-1.5 py-0.5 text-[11px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
        :class="isLight ? 'hover:bg-slate-100' : 'hover:bg-slate-700'"
        @click="adjustFontSize(2)"
      >
        A+
      </button>
      <button
        type="button"
        aria-label="Toggle bold"
        :aria-pressed="Boolean(selectedObject.bold)"
        title="Bold"
        class="rounded px-1.5 py-0.5 text-[11px] font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
        :class="
          selectedObject.bold
            ? 'bg-indigo-600 text-white'
            : isLight
              ? 'hover:bg-slate-100'
              : 'hover:bg-slate-700'
        "
        @click="toggleBold"
      >
        B
      </button>
      <span class="mx-0.5 h-4 w-px" :class="isLight ? 'bg-slate-200' : 'bg-slate-700'" aria-hidden="true" />
      <button
        type="button"
        aria-label="Duplicate selected object"
        title="Duplicate (Ctrl+D)"
        class="rounded px-1.5 py-0.5 text-[11px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
        :class="isLight ? 'hover:bg-slate-100' : 'hover:bg-slate-700'"
        @click="duplicateSelected"
      >
        Duplicate
      </button>
      <button
        type="button"
        aria-label="Delete selected object"
        title="Delete (Backspace)"
        class="rounded px-1.5 py-0.5 text-[11px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
        :class="isLight ? 'text-rose-600 hover:bg-rose-50' : 'text-rose-300 hover:bg-rose-950/80'"
        @click="deleteSelected"
      >
        Delete
      </button>
    </div>

    <!-- Bottom-Left Zoom Pill -->
    <div
      class="fixed bottom-3 left-3 z-20 flex items-center gap-0.5 rounded-xl border px-1.5 py-1 shadow-lg backdrop-blur"
      :class="isLight ? 'border-slate-200 bg-white/95 text-slate-700' : 'border-slate-700/90 bg-slate-900/95 text-slate-200'"
    >
      <button type="button" aria-label="Zoom out" class="rounded-lg px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" :class="isLight ? 'hover:bg-slate-100' : 'hover:bg-slate-800'" @click="setZoom(zoom - 0.15)">-</button>
      <button type="button" title="Reset zoom to 100%" aria-label="Reset zoom to 100%" class="min-w-[3rem] rounded-lg px-1.5 py-1 text-center text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" :class="isLight ? 'hover:bg-slate-100' : 'hover:bg-slate-800'" @click="resetZoom">{{ Math.round(zoom * 100) }}%</button>
      <button type="button" aria-label="Zoom in" class="rounded-lg px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" :class="isLight ? 'hover:bg-slate-100' : 'hover:bg-slate-800'" @click="setZoom(zoom + 0.15)">+</button>
      <span class="mx-0.5 h-4 w-px" :class="isLight ? 'bg-slate-200' : 'bg-slate-700'" aria-hidden="true" />
      <button type="button" title="Fit to content" aria-label="Fit to content" class="rounded-lg px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" :class="isLight ? 'hover:bg-slate-100' : 'hover:bg-slate-800'" @click="fitToContent">Fit</button>
    </div>

    <!-- Canvas Viewport -->
    <div
      ref="viewportRef"
      class="h-full w-full touch-none"
      :class="activeTool === 'select' ? 'cursor-grab active:cursor-grabbing' : 'cursor-crosshair'"
      :style="{
        backgroundImage: isLight
          ? 'radial-gradient(rgba(100,116,139,0.28) 1px, transparent 1px)'
          : 'radial-gradient(rgba(148,163,184,0.22) 1px, transparent 1px)',
        backgroundSize: `${Math.max(12, 24 * zoom)}px ${Math.max(12, 24 * zoom)}px`,
        backgroundPosition: `${pan.x}px ${pan.y}px`,
      }"
      @pointerdown="onCanvasPointerDown"
      @wheel="onWheel"
    >
      <div
        class="origin-top-left"
        :style="{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }"
      >
        <!-- Connectors SVG Overlay -->
        <svg class="pointer-events-none absolute top-0 left-0 overflow-visible" width="1" height="1">
          <template v-for="obj in visibleObjects" :key="`conn-${obj.id}`">
            <g v-if="obj.type === 'connector'">
              <line
                v-bind="connectorEndpoints(obj)"
                :stroke="selectedId === obj.id ? '#6366f1' : isLight ? '#64748b' : '#94a3b8'"
                :stroke-width="selectedId === obj.id ? 3.5 : 2.5"
              />
              <line
                v-if="canEdit"
                v-bind="connectorEndpoints(obj)"
                stroke="transparent"
                stroke-width="14"
                class="pointer-events-stroke cursor-pointer"
                @pointerdown.stop="selectConnector(obj.id)"
              />
            </g>
          </template>
        </svg>

        <!-- Canvas Objects -->
        <template v-for="obj in visibleObjects" :key="obj.id">
          <div
            v-if="obj.type !== 'connector'"
            :data-object-id="obj.id"
            class="absolute border shadow-md transition-shadow"
            :class="[
              obj.type === 'ellipse' ? 'rounded-full' : 'rounded-lg',
              obj.type === 'frame'
                ? 'z-0 border-dashed border-sky-400/70'
                : obj.type === 'text'
                  ? 'z-10 border-transparent hover:border-slate-600/80'
                  : 'z-10 border-slate-900/20 hover:shadow-lg',
              selectedId === obj.id ? 'ring-2 ring-indigo-500' : '',
              connectorSourceId === obj.id ? 'ring-2 ring-amber-400' : '',
              editingId === obj.id
                ? 'cursor-text'
                : activeTool === 'connector'
                  ? 'cursor-pointer'
                  : canEdit
                    ? 'cursor-move'
                    : 'cursor-default',
            ]"
            :style="{
              left: `${obj.x}px`,
              top: `${obj.y}px`,
              width: `${obj.w}px`,
              height: `${obj.h}px`,
              backgroundColor: objectBackground(obj),
              color: objectTextColor(obj),
            }"
            @pointerdown="(e) => onObjectPointerDown(e, obj)"
            @dblclick.stop="startEditing(obj.id)"
          >
            <textarea
              :value="obj.text"
              :readonly="!canEdit"
              :placeholder="placeholderFor(obj.type)"
              :aria-label="`${obj.type} text`"
              class="h-full w-full resize-none bg-transparent leading-snug outline-none select-text placeholder:opacity-45"
              :class="[
                obj.type === 'ellipse' ? 'px-7 py-5 text-center' : 'p-2.5',
                obj.type === 'frame' ? 'text-xs font-semibold tracking-wide' : '',
                obj.bold ? 'font-bold' : '',
                editingId === obj.id ? 'pointer-events-auto cursor-text overflow-auto' : 'pointer-events-none overflow-hidden',
              ]"
              :style="{
                fontSize: `${obj.fontSize || (obj.type === 'text' ? 18 : obj.type === 'frame' ? 12 : 14)}px`,
              }"
              @pointerdown="(e) => editingId === obj.id && e.stopPropagation()"
              @blur="editingId === obj.id && (editingId = null)"
              @input="(e) => canEdit && board.updateObject(obj.id, { text: (e.target as HTMLTextAreaElement).value })"
            />
            <div
              v-if="canEdit && selectedId === obj.id"
              role="presentation"
              aria-label="Resize object"
              class="absolute right-0 bottom-0 h-3.5 w-3.5 cursor-nwse-resize rounded-tl bg-indigo-500"
              @pointerdown="(e) => onResizePointerDown(e, obj)"
            />
          </div>
        </template>
      </div>

      <!-- Remote Awareness Cursors (screen-space, outside transformed canvas) -->
      <div class="pointer-events-none absolute inset-0 z-30 overflow-hidden">
        <div
          v-for="cursor in board.cursors.value"
          :key="cursor.clientId"
          class="absolute top-0 left-0 transition-transform duration-75"
          :style="{
            transform: `translate(${cursor.x * zoom + pan.x}px, ${cursor.y * zoom + pan.y}px)`,
          }"
        >
          <div class="h-3 w-3 rotate-45 border border-white" :style="{ backgroundColor: cursor.color }" />
          <div class="mt-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-white shadow" :style="{ backgroundColor: cursor.color }">
            {{ cursor.name }}
          </div>
        </div>
      </div>
    </div>

    <div v-if="connectorSourceId" class="fixed bottom-4 left-1/2 z-20 -translate-x-1/2 rounded-lg border border-indigo-700 bg-indigo-950 px-3 py-1.5 text-xs text-indigo-200">
      Click target object to finish connector
    </div>
  </div>
</template>
