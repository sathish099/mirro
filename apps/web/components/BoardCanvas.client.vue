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
}>()

const config = useRuntimeConfig()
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
const pan = reactive({ x: 0, y: 0 })
const zoom = ref(1)
const activeTool = ref<'select' | BoardObjectType>('select')
const selectedId = ref<string | null>(null)
const editingId = ref<string | null>(null)
const connectorSourceId = ref<string | null>(null)

watch(selectedId, (id) => {
  emit('select', id)
})

const canEdit = computed(() => {
  const r = props.role || 'editor'
  return r === 'owner' || r === 'editor'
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
      return { w: 180, h: 140, fill: '#fef08a', text: 'Sticky note' }
    case 'frame':
      return { w: 460, h: 320, fill: 'rgba(15,23,42,0.45)', text: 'Frame' }
    case 'ellipse':
      return { w: 150, h: 110, fill: '#dbeafe', text: '' }
    case 'text':
      return { w: 200, h: 48, fill: 'transparent', text: 'Text block' }
    case 'connector':
      return { w: 160, h: 40, fill: 'transparent', text: '' }
    default:
      return { w: 160, h: 110, fill: '#e2e8f0', text: '' }
  }
}

function onCanvasPointerDown(e: PointerEvent) {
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
  activeTool.value = 'select'
}

function startEditing(id: string, e: MouseEvent) {
  if (!canEdit.value) return
  editingId.value = id
  const target = e.currentTarget as HTMLElement | null
  nextTick(() => {
    target?.querySelector('textarea')?.focus()
  })
}

function onObjectPointerDown(e: PointerEvent, obj: BoardObject) {
  e.stopPropagation()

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
  } else if (e.key === 'Delete' || e.key === 'Backspace') {
    if (selectedId.value && !isEditableTarget(document.activeElement)) {
      board.deleteObject(selectedId.value)
      selectedId.value = null
    }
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
  <div class="relative h-screen w-screen overflow-hidden bg-slate-950 text-slate-100 select-none">
    <!-- Top Toolbar -->
    <div role="toolbar" aria-label="Board tools" class="fixed top-3 left-1/2 z-20 flex max-w-[calc(100vw-1.5rem)] -translate-x-1/2 items-center gap-1.5 overflow-x-auto whitespace-nowrap rounded-xl border border-slate-700 bg-slate-900/95 px-3 py-1.5 shadow-xl">
      <button
        v-for="tool in (['select', 'sticky', 'rect', 'ellipse', 'text', 'connector', 'frame'] as const)"
        :key="tool"
        type="button"
        :aria-pressed="activeTool === tool"
        :disabled="!canEdit && tool !== 'select'"
        class="rounded-lg px-2.5 py-1 text-xs font-medium capitalize transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-40"
        :class="activeTool === tool ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'"
        @click="activeTool = tool; connectorSourceId = null"
      >
        {{ tool }}
      </button>

      <span class="mx-1 h-4 w-px bg-slate-700" aria-hidden="true" />

      <button type="button" title="Undo (Ctrl+Z)" class="rounded-lg bg-slate-800 px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-40" :disabled="!canEdit || !board.canUndo.value" @click="board.undo()">
        Undo
      </button>
      <button type="button" title="Redo (Ctrl+Shift+Z)" class="rounded-lg bg-slate-800 px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-40" :disabled="!canEdit || !board.canRedo.value" @click="board.redo()">
        Redo
      </button>

      <span v-if="!canEdit" class="rounded-full bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-amber-300">
        {{ props.role === 'commenter' ? 'Comment only' : 'View only' }}
      </span>

      <span class="mx-1 h-4 w-px bg-slate-700" aria-hidden="true" />

      <div class="flex items-center gap-0.5">
        <button type="button" aria-label="Zoom out" class="rounded bg-slate-800 px-1.5 py-0.5 text-xs hover:bg-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" @click="setZoom(zoom - 0.15)">-</button>
        <button type="button" title="Reset zoom to 100%" aria-label="Reset zoom to 100%" class="min-w-[3rem] rounded px-1 py-0.5 text-center text-xs text-slate-300 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" @click="resetZoom">{{ Math.round(zoom * 100) }}%</button>
        <button type="button" aria-label="Zoom in" class="rounded bg-slate-800 px-1.5 py-0.5 text-xs hover:bg-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" @click="setZoom(zoom + 0.15)">+</button>
      </div>
      <span
        role="status"
        aria-live="polite"
        class="rounded-full px-2 py-0.5 text-[11px] font-semibold"
        :class="
          board.status.value === 'connected'
            ? 'bg-emerald-950 text-emerald-300'
            : board.status.value === 'offline'
              ? 'bg-rose-950 text-rose-300'
              : 'bg-amber-950 text-amber-300'
        "
      >
        {{ board.status.value }}
      </span>
    </div>

    <!-- Canvas Viewport -->
    <div
      ref="viewportRef"
      class="h-full w-full touch-none"
      :class="activeTool === 'select' ? 'cursor-grab active:cursor-grabbing' : 'cursor-crosshair'"
      :style="{
        backgroundImage: 'radial-gradient(rgba(148,163,184,0.22) 1px, transparent 1px)',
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
            <line
              v-if="obj.type === 'connector'"
              v-bind="connectorEndpoints(obj)"
              stroke="#94a3b8"
              stroke-width="2.5"
            />
          </template>
        </svg>

        <!-- Canvas Objects -->
        <template v-for="obj in visibleObjects" :key="obj.id">
          <div
            v-if="obj.type !== 'connector'"
            class="absolute border shadow-sm"
            :class="[
              obj.type === 'ellipse' ? 'rounded-full' : 'rounded-lg',
              obj.type === 'frame' ? 'z-0 border-dashed border-sky-400/70' : 'z-10 border-slate-900/20',
              selectedId === obj.id ? 'ring-2 ring-indigo-500' : '',
            ]"
            :style="{
              left: `${obj.x}px`,
              top: `${obj.y}px`,
              width: `${obj.w}px`,
              height: `${obj.h}px`,
              backgroundColor: obj.fill || '#fef08a',
              color: obj.type === 'text' ? '#f8fafc' : '#0f172a',
            }"
            @pointerdown="(e) => onObjectPointerDown(e, obj)"
            @dblclick.stop="(e) => startEditing(obj.id, e)"
          >
            <textarea
              :value="obj.text"
              :readonly="!canEdit"
              :aria-label="`${obj.type} text`"
              class="h-full w-full resize-none bg-transparent p-2 text-sm outline-none"
              :class="[
                obj.type === 'frame' ? 'text-xs font-semibold text-sky-200' : '',
                editingId === obj.id ? 'pointer-events-auto cursor-text' : 'pointer-events-none',
              ]"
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

    <div v-if="connectorSourceId" class="fixed bottom-4 left-1/2 z-20 -translate-x-1/2 rounded-lg bg-indigo-950 px-3 py-1.5 text-xs text-indigo-200 border border-indigo-700">
      Click target object to finish connector
    </div>
  </div>
</template>
