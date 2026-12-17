import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { parseFragment, serialize } from 'parse5'
import MarkdownIt from 'markdown-it'
import footnotes from 'markdown-it-footnote'
import sanitize from 'sanitize-html'
import { parse as yaml } from 'yaml'

export const hash = data => createHash('sha256').update(data).digest('hex')
const md = new MarkdownIt({ html: true }).use(footnotes)
const limits = { xiaohongshu: 20, weixin: 64, zhihu: 100, juejin: 80 }

function local(root, file) {
  if (!file || typeof file !== 'string') throw Error('缺少文件路径')
  const resolved = fs.realpathSync(path.resolve(root, file))
  const rel = path.relative(root, resolved)
  if (path.isAbsolute(rel) || rel.split(path.sep).some(x => x.startsWith('.') || x.includes(':'))) {
    throw Error('只允许文章工程内的非隐藏文件')
  }
  if (!fs.statSync(resolved).isFile()) throw Error('需要普通文件')
  return resolved
}

function checkKeys(obj, allowed) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw Error('应填写配置对象')
  for (const key of Object.keys(obj)) if (!allowed.includes(key)) throw Error('未知配置项 ' + key)
}

function imageType(data) {
  if (data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png'
  if (data.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg'
  if (/^GIF8[79]a/.test(data.toString('ascii', 0, 6))) return 'image/gif'
  if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  throw Error('仅支持 PNG、JPEG、GIF、WebP 配图')
}

function text(node) {
  return node.value ?? (node.childNodes || []).map(text).join('')
}
function walk(node, visit) {
  visit(node)
  for (const child of node.childNodes || []) walk(child, visit)
}
function remote(src) {
  if (!/^https?:\/\//i.test(src)) return false
  const url = new URL(src)
  if (url.username || url.password) throw Error('链接包含凭据')
  return true
}

function prepare(root, plan, platform, target, cache) {
  checkKeys(target, ['article', 'title', 'cover', 'account', 'topics', 'summary'])
  const source = local(root, target.article ?? plan.article)
  if (!/\.(md|markdown|html?)$/i.test(source)) throw Error('需要 Markdown 或 HTML 文件')
  let body = fs.readFileSync(source, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  let meta = {}
  if (/\.html?$/i.test(source)) {
    meta.title = body.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]
    body = body.replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '')
  } else {
    const front = body.match(/^---\n([\s\S]*?)\n---(?:\n|$)/)
    if (front) {
      meta = yaml(front[1], { maxAliasCount: 0 }) || {}
      body = body.slice(front[0].length)
    }
    body = md.render(body)
  }
  const clean = sanitize(body, {
    allowedTags: [...sanitize.defaults.allowedTags, 'img', 'del'],
    allowedAttributes: { a: ['href', 'title', 'id'], li: ['id'], img: ['src', 'alt', 'title'], code: ['class'], ol: ['start'] },
    allowedSchemes: ['http', 'https', 'mailto'], allowProtocolRelative: false
  })
  const doc = parseFragment(clean)
  const first = doc.childNodes.find(n => n.tagName)
  const headline = first?.tagName === 'h1' ? text(first).trim() : ''
  if (headline) doc.childNodes.splice(doc.childNodes.indexOf(first), 1)
  const title = target.title ?? plan.title ?? meta.title ?? headline
  if (typeof title !== 'string' || !title.trim() || /[\r\n]/.test(title)) throw Error(platform + ' 缺少单行标题')
  const limit = limits[platform]
  if (limit && Array.from(title).length > limit) throw Error(platform + ' 标题超过 ' + limit + ' 字，请单独设置标题')
  const topics = target.topics ?? plan.topics ?? []
  const summary = target.summary ?? plan.summary ?? meta.summary ?? ''
  if (!Array.isArray(topics) || topics.some(t => typeof t !== 'string' || !t.trim()) || typeof summary !== 'string') {
    throw Error('topics 需要字符串数组，summary 需要文本')
  }
  if (target.account !== undefined && (typeof target.account !== 'string' || !target.account.trim())) {
    throw Error('account 应为账号名或用户 ID 字符串')
  }
  const assets = new Map()
  const refs = []
  const urls = new Set()
  function resolve(src, base) {
    if (typeof src !== 'string' || !src.trim()) throw Error('图片地址无效')
    if (remote(src)) {
      urls.add(src)
      return src
    }
    const file = local(root, path.resolve(base, decodeURIComponent(src)))
    if (!cache.has(file)) {
      if (fs.statSync(file).size > 12 * 1024 ** 2) throw Error('单张图片超过 12 MiB')
      const data = fs.readFileSync(file)
      cache.set(file, { filename: file, data, mime: imageType(data), key: hash(data) })
    }
    const asset = cache.get(file)
    assets.set(asset.key, asset)
    return asset.key
  }
  walk(doc, n => {
    if (n.tagName === 'img') {
      const attr = n.attrs.find(a => a.name === 'src')
      const key = resolve(attr?.value, path.dirname(source))
      refs.push({ attr, key })
    }
    if (n.tagName === 'a') {
      const href = n.attrs.find(a => a.name === 'href')?.value
      if (href && !remote(href) && !/^(#|mailto:)/i.test(href)) throw Error('请改用完整的文章链接 ' + href)
    }
  })
  if (!text(doc).trim() && !refs.length) throw Error(platform + ' 正文为空')
  const coverSrc = target.cover === undefined ? plan.cover : target.cover
  const cover = coverSrc ? resolve(coverSrc, root) : undefined
  function render(links = new Map()) {
    for (const { attr, key } of refs) attr.value = links.get(key) ?? key
    return { title: title.trim(), content: serialize(doc), cover: links.get(cover) ?? cover }
  }
  const fingerprint = hash(JSON.stringify(render()))
  return { platform, account: target.account, topics, summary, assets, fingerprint, render,
    title: title.trim(), characters: Array.from(text(doc).trim()).length, images: refs.length, remoteImages: [...urls] }
}

export function readPlan(filename, only) {
  const root = fs.realpathSync(path.dirname(filename))
  const plan = JSON.parse(fs.readFileSync(filename, 'utf8').replace(/^\uFEFF/, ''))
  checkKeys(plan, ['article', 'title', 'cover', 'summary', 'topics', 'targets'])
  if (!plan.targets || typeof plan.targets !== 'object' || Array.isArray(plan.targets)) throw Error('缺少 targets')
  const keys = Object.keys(plan.targets)
  const ids = only === undefined ? keys : only.split(',').map(x => x.trim())
  if (!ids.length || ids.some(x => !/^[a-z0-9][a-z0-9_-]*$/.test(x) || !keys.includes(x)) ||
      new Set(ids).size !== ids.length) throw Error('请检查目标平台，不能重复或留空')
  const cache = new Map()
  return { root, jobs: ids.map(id => prepare(root, plan, id, plan.targets[id], cache)) }
}

const escape = s => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

export function preview(root, job) {
  const folder = path.join(root, '.article-publish', 'preview')
  fs.mkdirSync(folder, { recursive: true })
  const links = new Map()
  for (const [key, asset] of job.assets) links.set(key, 'data:' + asset.mime + ';base64,' + asset.data.toString('base64'))
  const { title, content, cover } = job.render(links)
  const filename = path.join(folder, job.platform + '.html')
  fs.writeFileSync(filename, [
    '<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; base-uri \'none\'">',
    '<title>' + escape(title) + '</title>',
    '<style>body{max-width:720px;margin:5vh auto;padding:0 5%;font:17px/1.85 system-ui;color:#233244}aside{padding:1em;background:#eef7f4;color:#165e50;font-size:14px}h1{line-height:1.35}img{max-width:100%}pre{overflow:auto;background:#f3f5f8;padding:1em}blockquote{border-left:3px solid #487d72;padding-left:1em}table{border-collapse:collapse}td,th{border:1px solid #ccd;padding:.4em}body{overflow-wrap:anywhere}</style>',
    '<aside>' + escape(job.platform) + ' · 本地预览 · ' + job.characters + ' 字 · ' + job.images + ' 张正文图',
    '<br>摘要和话题供编辑页核对　' + escape([job.summary, ...job.topics].join(' ')),
    job.remoteImages.length ? '<br>离线预览不加载外链图片，请核对来源<br>' + job.remoteImages.map(escape).join('<br>') : '',
    '</aside><h1>' + escape(title) + '</h1>', cover ? '<img alt="封面" src="' + escape(cover) + '">' : '',
    '<article>' + content + '</article></html>'
  ].join('\n'))
  return filename
}
