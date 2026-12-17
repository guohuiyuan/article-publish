import { WebSocketServer, WebSocket } from 'ws'
import { randomUUID, timingSafeEqual } from 'node:crypto'

function matches(value, expected) {
  if (typeof value !== 'string') return false
  const buf = Buffer.from(value)
  return buf.length === expected.length && timingSafeEqual(buf, expected)
}

// One authenticated extension and one in-flight request. Never replay after disconnect.
export async function withExtension(run) {
  const token = process.env.WECHATSYNC_TOKEN
  if (!token?.trim()) throw Error('请在本机设置 WECHATSYNC_TOKEN，与扩展同步桥接的 Token 一致')
  const port = Number(process.env.SYNC_WS_PORT || 9527)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('SYNC_WS_PORT 无效')
  const server = new WebSocketServer({
    host: '127.0.0.1', port, maxPayload: 4 * 1024 ** 2,
    verifyClient: ({origin}) => /^chrome-extension:\/\/[a-p]{32}$/.test(origin)
  })
  let socket, pending, connectTimer
  try {
    await new Promise((resolve, reject) => {
      server.on('error', () => reject(Error('无法监听本地端口，请检查是否有其他桥接正在运行')))
      server.on('listening', () => console.error('等待 Wechatsync 扩展连接 ws://127.0.0.1:' + port))
      connectTimer = setTimeout(() => reject(Error('扩展未连接，请检查同步桥接开关、地址和 Token')), 45000)
      server.on('connection', ws => {
        const timeout = setTimeout(() => ws.terminate(), 4000)
        ws.on('error', () => ws.terminate())
        ws.on('close', () => {
          clearTimeout(timeout)
          if (socket === ws) pending?.reject(Error('扩展连接中断'))
        })
        ws.on('message', bytes => {
          let msg
          try { msg = JSON.parse(bytes.toString()) } catch { return ws.terminate() }
          if (ws !== socket) {
            if (socket || msg?.method !== 'auth' || !matches(msg.token, Buffer.from(token))) {
              return ws.close(1008)
            }
            clearTimeout(timeout)
            clearTimeout(connectTimer)
            socket = ws
            return resolve()
          }
          if (!pending || msg?.id !== pending.id) return
          if (msg.error) pending.reject(Error('扩展调用失败，请查看平台记录'))
          else pending.resolve(msg.result)
        })
      })
    })
    async function rpc(method, params = {}) {
      if (pending || socket.readyState !== WebSocket.OPEN) throw Error('扩展连接不可用')
      const id = randomUUID()
      let timer
      try {
        return await new Promise((resolve, reject) => {
          pending = { id, resolve, reject }
          timer = setTimeout(() => reject(Error('扩展响应超时')), 120000)
          socket.send(JSON.stringify({ id, method, params, token }))
        })
      } finally {
        clearTimeout(timer)
        pending = null
      }
    }
    return await run(rpc)
  } finally {
    clearTimeout(connectTimer)
    for (const client of server.clients) client.terminate()
    server.close()
  }
}

export async function upload(rpc, platform, asset) {
  const imageData = asset.data.toString('base64')
  const mimeType = asset.mime
  const size = 256 * 1024
  let result
  if (imageData.length <= size) {
    result = await rpc('uploadImage', { imageData, mimeType, platform })
  } else {
    const uploadId = randomUUID()
    const totalChunks = Math.ceil(imageData.length / size)
    await rpc('uploadImage:start', { uploadId, totalChunks, mimeType, platform })
    for (let i = 0; i < totalChunks; i++) {
      await rpc('uploadImage:chunk', { uploadId, chunkIndex: i, data: imageData.slice(i * size, (i + 1) * size) })
    }
    result = await rpc('uploadImage:complete', { uploadId })
  }
  if (result?.platform !== platform || !/^https?:\/\//i.test(result.url)) throw Error('图片上传结果异常')
  return result.url
}
