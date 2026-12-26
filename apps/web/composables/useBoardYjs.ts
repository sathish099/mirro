import * as Y from 'yjs'
import { IndexeddbPersistence } from 'y-indexeddb'
import * as encoding from 'lib0/encoding'
import * as decoding from 'lib0/decoding'
import * as syncProtocol from 'y-protocols/sync'
import {
  Awareness,
  encodeAwarenessUpdate,
  applyAwarenessUpdate,
  removeAwarenessStates,
} from 'y-protocols/awareness'

export type BoardObjectType = 'sticky' | 'rect' | 'ellipse' | 'text' | 'connector' | 'frame'

export interface BoardObject {
  id: string
  type: BoardObjectType
  x: number
  y: number
  w: number
  h: number
  text: string
  fill?: string
  fontSize?: number
  bold?: boolean
  fromId?: string
  toId?: string
}

export interface RemoteCursor {
  clientId: number
  name: string
  role: string
  color: string
  x: number
  y: number
}

const MSG_SYNC = 0
const MSG_AWARENESS = 1
const LOCAL_ORIGIN = 'local-ui'

function roleColor(role: string): string {
  switch (role) {
    case 'owner':
      return '#dc2626'
    case 'editor':
      return '#2563eb'
    case 'commenter':
      return '#d97706'
    default:
      return '#4b5563'
  }
}

export function useBoardYjs(opts: {
  boardId: string
  token: string
  wsBaseUrl: string
  userName: string
  role?: string
}) {
  const objects = ref<Record<string, BoardObject>>({})
  const cursors = ref<RemoteCursor[]>([])
  const status = ref<'connecting' | 'connected' | 'offline'>('connecting')
  const canUndo = ref(false)
  const canRedo = ref(false)
  const aiUndoStack = ref<string[][]>([])
  const canUndoAi = computed(() => aiUndoStack.value.length > 0)

  const doc = new Y.Doc()
  const objectsMap = doc.getMap<Y.Map<any>>('objects')
  const awareness = new Awareness(doc)

  const undoManager = new Y.UndoManager(objectsMap, {
    trackedOrigins: new Set([LOCAL_ORIGIN]),
  })

  const refreshUndoState = () => {
    canUndo.value = undoManager.undoStack.length > 0
    canRedo.value = undoManager.redoStack.length > 0
  }
  undoManager.on('stack-item-added', refreshUndoState)
  undoManager.on('stack-item-popped', refreshUndoState)

  const syncObjectsFromYjs = () => {
    const next: Record<string, BoardObject> = {}
    objectsMap.forEach((entry, id) => {
      next[id] = {
        id,
        type: (entry.get('type') as BoardObjectType) || 'sticky',
        x: Number(entry.get('x') ?? 0),
        y: Number(entry.get('y') ?? 0),
        w: Number(entry.get('w') ?? 160),
        h: Number(entry.get('h') ?? 100),
        text: String(entry.get('text') ?? ''),
        fill: entry.get('fill') ? String(entry.get('fill')) : undefined,
        fontSize: entry.get('fontSize') ? Number(entry.get('fontSize')) : undefined,
        bold: entry.get('bold') !== undefined ? Boolean(entry.get('bold')) : undefined,
        fromId: entry.get('fromId') ? String(entry.get('fromId')) : undefined,
        toId: entry.get('toId') ? String(entry.get('toId')) : undefined,
      }
    })
    objects.value = next
  }

  let rafId: number | null = null
  const scheduleSync = () => {
    if (rafId !== null) return
    rafId = requestAnimationFrame(() => {
      rafId = null
      syncObjectsFromYjs()
    })
  }

  objectsMap.observe((event) => {
    const addedAiIds: string[] = []
    event.changes.keys.forEach((change, key) => {
      if (change.action === 'add' && key.startsWith('ai-')) {
        addedAiIds.push(key)
      }
    })
    if (addedAiIds.length > 0) {
      aiUndoStack.value = [...aiUndoStack.value, addedAiIds]
    }
  })

  objectsMap.observeDeep(() => {
    scheduleSync()
  })

  const syncCursorsFromAwareness = () => {
    const list: RemoteCursor[] = []
    awareness.getStates().forEach((state, clientId) => {
      if (clientId === doc.clientID) return
      const user = state?.user
      const cursor = state?.cursor
      if (!user && !cursor) return
      list.push({
        clientId,
        name: String(user?.name || `Peer ${clientId}`),
        role: String(user?.role || 'editor'),
        color: roleColor(String(user?.role || 'editor')),
        x: Number(cursor?.x ?? 0),
        y: Number(cursor?.y ?? 0),
      })
    })
    cursors.value = list
  }

  awareness.on('update', syncCursorsFromAwareness)

  const idb = new IndexeddbPersistence(`mirro-board-${opts.boardId}`, doc)
  idb.on('synced', () => {
    syncObjectsFromYjs()
  })

  let ws: WebSocket | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let disposed = false
  let lastCursorSent = 0

  const sendBinary = (data: Uint8Array) => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(data)
    }
  }

  const sendAwarenessState = (cursor?: { x: number; y: number }, includeUser = false) => {
    if (includeUser) {
      awareness.setLocalStateField('user', {
        name: opts.userName,
        role: opts.role || 'editor',
      })
    }
    if (cursor) {
      awareness.setLocalStateField('cursor', cursor)
    }
    const enc = encoding.createEncoder()
    encoding.writeVarUint(enc, MSG_AWARENESS)
    encoding.writeVarUint8Array(enc, encodeAwarenessUpdate(awareness, [doc.clientID]))
    sendBinary(encoding.toUint8Array(enc))
  }

  const connectWs = () => {
    if (disposed) return
    status.value = 'connecting'
    const sep = opts.wsBaseUrl.includes('?') ? '&' : '?'
    const url = `${opts.wsBaseUrl}/${encodeURIComponent(opts.boardId)}${sep}token=${encodeURIComponent(opts.token)}`
    const socket = new WebSocket(url)
    socket.binaryType = 'arraybuffer'
    ws = socket

    socket.addEventListener('open', () => {
      status.value = 'connected'
      const syncEnc = encoding.createEncoder()
      encoding.writeVarUint(syncEnc, MSG_SYNC)
      syncProtocol.writeSyncStep1(syncEnc, doc)
      sendBinary(encoding.toUint8Array(syncEnc))
      sendAwarenessState(undefined, true)
    })

    socket.addEventListener('message', (event) => {
      const bytes = new Uint8Array(event.data as ArrayBuffer)
      if (!bytes.byteLength) return
      const dec = decoding.createDecoder(bytes)
      const msgType = decoding.readVarUint(dec)

      if (msgType === MSG_SYNC) {
        const replyEnc = encoding.createEncoder()
        encoding.writeVarUint(replyEnc, MSG_SYNC)
        syncProtocol.readSyncMessage(dec, replyEnc, doc, 'ws-remote')
        if (encoding.length(replyEnc) > 1) {
          sendBinary(encoding.toUint8Array(replyEnc))
        }
        scheduleSync()
      } else if (msgType === MSG_AWARENESS) {
        const update = decoding.readVarUint8Array(dec)
        applyAwarenessUpdate(awareness, update, 'ws-remote')
      }
    })

    socket.addEventListener('close', (event) => {
      if (disposed || ws !== socket) return
      status.value = 'offline'
      if (event.code === 4001 || event.code === 4003) return
      reconnectTimer = setTimeout(connectWs, 1500)
    })

    socket.addEventListener('error', () => {
      status.value = 'offline'
    })
  }

  doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin === 'ws-remote' || !update.byteLength) return
    const enc = encoding.createEncoder()
    encoding.writeVarUint(enc, MSG_SYNC)
    syncProtocol.writeUpdate(enc, update)
    sendBinary(encoding.toUint8Array(enc))
  })

  connectWs()

  const createObject = (payload: Omit<BoardObject, 'id'> & { id?: string }) => {
    const id = payload.id || crypto.randomUUID()
    doc.transact(() => {
      const map = new Y.Map<any>()
      map.set('type', payload.type)
      map.set('x', payload.x)
      map.set('y', payload.y)
      map.set('w', payload.w)
      map.set('h', payload.h)
      map.set('text', payload.text)
      if (payload.fill) map.set('fill', payload.fill)
      if (payload.fontSize) map.set('fontSize', payload.fontSize)
      if (payload.bold !== undefined) map.set('bold', payload.bold)
      if (payload.fromId) map.set('fromId', payload.fromId)
      if (payload.toId) map.set('toId', payload.toId)
      objectsMap.set(id, map)
    }, LOCAL_ORIGIN)
    return id
  }

  const updateObject = (id: string, patch: Partial<BoardObject>) => {
    const existing = objectsMap.get(id)
    if (!existing) return
    doc.transact(() => {
      for (const [k, v] of Object.entries(patch)) {
        if (k === 'id' || v === undefined) continue
        existing.set(k, v)
      }
    }, LOCAL_ORIGIN)
  }

  const deleteObject = (id: string) => {
    if (!objectsMap.has(id)) return
    doc.transact(() => {
      objectsMap.delete(id)
    }, LOCAL_ORIGIN)
  }

  const setCursor = (x: number, y: number) => {
    const now = performance.now()
    if (now - lastCursorSent < 40) return
    lastCursorSent = now
    sendAwarenessState({ x, y })
  }

  const undo = () => {
    undoManager.undo()
    refreshUndoState()
  }

  const redo = () => {
    undoManager.redo()
    refreshUndoState()
  }

  const undoAiEdit = () => {
    if (aiUndoStack.value.length === 0) return
    const lastBatch = aiUndoStack.value[aiUndoStack.value.length - 1]
    aiUndoStack.value = aiUndoStack.value.slice(0, -1)
    doc.transact(() => {
      for (const id of lastBatch) {
        objectsMap.delete(id)
      }
    }, LOCAL_ORIGIN)
    refreshUndoState()
  }

  const destroy = () => {
    disposed = true
    if (rafId !== null) {
      cancelAnimationFrame(rafId)
      rafId = null
    }
    if (reconnectTimer) clearTimeout(reconnectTimer)
    removeAwarenessStates(awareness, [doc.clientID], 'local-close')
    ws?.close()
    undoManager.destroy()
    awareness.destroy()
    void idb.destroy()
    doc.destroy()
  }

  return {
    objects,
    cursors,
    status,
    canUndo,
    canRedo,
    canUndoAi,
    createObject,
    updateObject,
    deleteObject,
    setCursor,
    undo,
    redo,
    undoAiEdit,
    destroy,
  }
}
