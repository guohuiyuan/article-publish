import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { hash } from './prepare.mjs'
import { upload } from './bridge.mjs'

export async function accounts(rpc) {
  const list = await rpc('listPlatforms', { forceRefresh: true })
  if (!Array.isArray(list)) throw Error('扩展未返回平台列表')
  return list.map(p => ({
    platform: p.id, name: p.name, account: p.username, loggedIn: p.isAuthenticated === true,
    draft: Array.isArray(p.capabilities) && p.capabilities.includes('draft')
  }))
}

// Keep only routing fields. In particular, Weixin editor URLs can include a session token.
function cleanUrl(value) {
  if (typeof value !== 'string') return
  let url
  try { url = new URL(value) } catch { return }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return
  url.hash = ''
  const allowed = new Set(['id', 'aid', 'articleId', 'article_id', 'postId', 'appmsgid', 't', 'action', 'type', 'lang', 'draftId'])
  for (const key of [...url.searchParams.keys()]) if (!allowed.has(key)) url.searchParams.delete(key)
  return url.href
}

function entry(root, job) {
  const folder = path.join(root, '.article-publish', 'receipts')
  const file = path.join(folder, job.platform + '.json')
  const load = () => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
  const write = (data, create = false) => {
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
    const tmp = create ? file : file + '.' + randomUUID()
    fs.writeFileSync(tmp, JSON.stringify({ ...data, updated: new Date().toISOString() }, null, 2),
      { flag: 'wx', mode: 0o600 })
    if (!create) fs.renameSync(tmp, file)
  }
  return { file, load, write }
}

export function status(root, job) {
  const previous = entry(root, job).load()
  if (!previous) return { platform: job.platform, state: 'not_sent' }
  return { ...previous, changed: job.fingerprint !== previous.fingerprint || job.account !== previous.account }
}

export function recordBrowser(root, job, state, url) {
  const link = cleanUrl(url)
  if (!job.account || !link || !['draft','submitted','published'].includes(state)) {
    throw Error('网页记录需要 account、有效状态和平台链接')
  }
  const { platform, account, title, fingerprint } = job
  entry(root, job).write({ platform, account, title, fingerprint, state, verifiedUrl: link, source: 'browser' }, true)
  return status(root, job)
}

// Only record evidence already checked in the platform UI. No remote call.
export function mark(root, job, state, url) {
  const record = entry(root, job)
  const old = record.load()
  if (!old) throw Error('无同步回执')
  if (state === 'absent') {
    if (!['pending', 'uncertain'].includes(old.state)) throw Error('已成功的回执不可重置')
    fs.renameSync(record.file, record.file + '.' + randomUUID() + '.archived')
    return { platform: job.platform, state: 'archived' }
  }
  const next = { pending: ['draft','submitted','published'], uncertain: ['draft','submitted','published'],
    draft: ['submitted','published'], submitted: ['published'] }
  if (!next[old.state]?.includes(state)) throw Error('回执不允许该状态变更')
  const link = cleanUrl(url)
  if (!link) throw Error('回填需要有效的平台链接')
  record.write({ ...old, state, verifiedUrl: link, source: 'manual' })
  return status(root, job)
}

async function send(root, job, list, rpc) {
  const { platform, account, fingerprint, title } = job
  const record = entry(root, job)
  if (record.load()) return { ...status(root, job), skipped: true }
  const item = list.find(p => p.platform === platform)
  if (!item?.draft) return { platform, state: 'unsupported' }
  if (!item.loggedIn) return { platform, state: 'logged_out' }
  const auth = await rpc('checkAuth', { platform })
  if (auth?.isAuthenticated !== true) return { platform, state: 'logged_out' }
  if (!account || ![auth.username, auth.userId?.toString()].includes(account)) {
    return { platform, state: 'account_mismatch' }
  }

  const initial = { platform, account, fingerprint, title, state: 'pending' }
  // Reserve the platform before the first side effect, including image uploads.
  record.write(initial, true)
  let phase = 'images'
  try {
    const links = new Map()
    for (const [id, asset] of job.assets) links.set(id, await upload(rpc, platform, asset))
    phase = 'article'
    const response = await rpc('syncArticle', {
      source: 'mcp', platforms: [platform], article: job.render(links)
    })
    const results = response?.results
    const r = Array.isArray(results) && results.length === 1 && results[0]?.platform === platform ? results[0] : null
    const draft = r?.success === true && r.draftOnly === true
    const postId = String(r?.postId ?? '')
    record.write({
      ...initial, state: draft ? 'draft' : 'uncertain', phase,
      postId: /^[\w-]{1,128}$/.test(postId) ? postId : undefined,
      editorUrl: cleanUrl(r?.postUrl)
    })
  } catch {
    record.write({ ...initial, state: 'uncertain', phase })
  }
  return status(root, job)
}

export async function sync({root, jobs}, rpc) {
  const list = await accounts(rpc)
  const results = []
  for (const job of jobs) {
    try {
      results.push(await send(root, job, list, rpc))
    } catch {
      results.push({ platform: job.platform, state: 'check_receipt' })
    }
  }
  return results
}
