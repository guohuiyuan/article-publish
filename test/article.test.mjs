import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { readPlan, preview } from '../scripts/prepare.mjs'
import { sync, mark, status, recordBrowser } from '../scripts/distribute.mjs'

const cli = fileURLToPath(new URL('../scripts/article.mjs', import.meta.url))
function setup(t, targets = { zhihu: {account: '小林'}, juejin: {account: '小林'} }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'article-test-'))
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  const file = path.join(root, 'publish.json')
  const write = (name, data) => fs.writeFileSync(path.join(root, name), data)
  write('post.md', '# 标题\n\n正文和**重点**')
  write('publish.json', JSON.stringify({ article: 'post.md', targets }))
  return { root, file, write, read: only => readPlan(file, only) }
}
const login = { isAuthenticated: true, username: '小林', capabilities: ['article','draft'] }
const platforms = ['zhihu','juejin'].map(id => ({...login,id}))
const mock = async (method, params) => {
  if (method === 'listPlatforms') return platforms
  if (method === 'checkAuth') return login
  if (method === 'syncArticle') return {results: [{
    platform: params.platforms[0], success: true, draftOnly: true, postId: '73',
    postUrl: 'https://example.org/edit?id=73&token=secret#secret'
  }]}
  throw Error(method)
}

test('CLI init and sync without --send stay local and never overwrite a plan', t => {
  const {root} = setup(t)
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], {cwd: root, encoding:'utf8', env:{...process.env, WECHATSYNC_TOKEN:''}})
  const data = JSON.parse(run('sync','publish.json').stdout)
  assert.equal(data.length, 2)
  assert.ok(data.every(x => x.state === 'local_only' && fs.existsSync(x.preview)))
  assert.equal(run('init','post.md','--platforms','zhihu').status, 1)
  fs.unlinkSync(path.join(root,'publish.json'))
  assert.equal(run('init','post.md','--platforms','zhihu').status, 0)
  assert.equal(run('sync','publish.json','--send').status, 1)
  assert.equal(run('accounts').status, 1)
})

test('HTML, Markdown, front matter and platform overrides render without active content', t => {
  const {root,write,read} = setup(t, {zhihu: {}, juejin: {article:'other.html', title:'专栏'}})
  write('post.md','---\ntitle: 原标题\n---\n# 正文标题\n\n**重点**\n\n<script>alert(1)</script>')
  write('other.html','<h1>删去</h1><p onclick="evil()">正文</p>')
  const [a,b] = read().jobs
  assert.equal(a.title, '原标题')
  assert.equal(b.title, '专栏')
  assert.equal(b.render().content, '<p>正文</p>')
  const html = fs.readFileSync(preview(root,a),'utf8')
  assert.match(html, /<strong>重点<\/strong>/)
  assert.doesNotMatch(html,/alert|正文标题/)
})

test('footnotes preserve inline and return anchors and external sources on each platform', t => {
  const {write,read} = setup(t)
  write('post.md','# 春雨\n\n原文[^1]。\n\n[^1]: [观测日志](https://example.org/rain)')
  for (const job of read().jobs) {
    const {content} = job.render()
    for (const id of ['fn1','fnref1']) {
      assert.ok(content.includes('href="#' + id + '"'))
      assert.ok(content.includes('id="' + id + '"'))
    }
    assert.ok(content.includes('href="https://example.org/rain"'))
  }
})

test('invalid targets, platform limits and missing or private assets fail before sending', t => {
  const {write, read} = setup(t, {xiaohongshu: {}})
  assert.throws(() => read('zhihu'))
  assert.throws(() => read('xiaohongshu,xiaohongshu'))
  write('post.md','# ' + '字'.repeat(21) + '\n\n正文')
  assert.throws(() => read(), /20/)
  write('.env','private')
  for (const src of ['missing.png','.env','javascript:alert(1)','../outside.png']) {
    write('post.md','# 标题\n\n<img src="' + src + '">')
    assert.throws(() => read())
  }
})

test('a draft is saved once, filtered and backfilled independently of changed content', async t => {
  const {read, write} = setup(t)
  const {root,jobs} = read('zhihu')
  const [r] = await sync({root,jobs}, mock)
  assert.equal(r.state,'draft')
  assert.equal(r.editorUrl,'https://example.org/edit?id=73')
  write('post.md','# 新标题\n\n不同版本')
  const [again] = await sync(read('zhihu'), mock)
  assert.ok(again.skipped && again.changed)
  assert.throws(() => mark(root, jobs[0], 'absent'))
  assert.equal(mark(root,jobs[0],'published','https://example.org/p/73').state,'published')
  assert.throws(() => mark(root,jobs[0],'draft','https://example.org/'))
})

test('missing draft capability, wrong account and logged-out platforms are excluded', async t => {
  const {read} = setup(t, {zhihu:{account:'另一个'}, juejin:{account:'小林'}, other:{account:'小林'}})
  const result = await sync(read(), async (method,params) => {
    if (method === 'listPlatforms') return [platforms[0],{...platforms[1],isAuthenticated:false},{...login,id:'other',capabilities:[]}]
    assert.equal(method,'checkAuth')
    return mock(method,params)
  })
  assert.deepEqual(result.map(x => x.state), ['account_mismatch','logged_out','unsupported'])
})

test('lost reply never triggers a blind retry or prevents the next site', async t => {
  const {read} = setup(t)
  const plan = read()
  const result = await sync(plan, async (method,p) => {
    if (method === 'syncArticle' && p.platforms[0] === 'zhihu') throw Error('lost')
    return mock(method,p)
  })
  assert.deepEqual(result.map(x => x.state), ['uncertain','draft'])
  assert.ok((await sync(plan, mock)).every(x => x.skipped))
  mark(plan.root,plan.jobs[0],'absent')
  assert.equal(status(plan.root,plan.jobs[0]).state,'not_sent')
  assert.equal((await sync(read('zhihu'), mock))[0].state,'draft')
})

test('mixed-up, failed or unclassified replies are never labeled published', async t => {
  const {read} = setup(t)
  const plan = read('zhihu')
  for (const result of [{platform:'wrong',success:true,draftOnly:true},{platform:'zhihu',success:true},{platform:'zhihu',success:false}]) {
    const [r] = await sync(plan, async (m,p) => m === 'syncArticle' ? {results:[result]} : mock(m,p))
    assert.equal(r.state,'uncertain')
    mark(plan.root,plan.jobs[0],'absent')
  }
})

test('web entries stop later uploads and retain only non-sensitive URL fields', async t => {
  const { read } = setup(t)
  const plan = read('zhihu')
  const args = [plan.root, plan.jobs[0], 'draft', 'https://example.org/editor?id=42&token=private']
  assert.equal(recordBrowser(...args).verifiedUrl, 'https://example.org/editor?id=42')
  assert.throws(() => recordBrowser(...args))
  assert.ok((await sync(plan, mock))[0].skipped)
})

test('concurrent runs reserve the same draft exclusively', async t => {
  const {read} = setup(t)
  let calls = 0
  const rpc = async (m,p) => {
    if (m === 'syncArticle') calls++
    return mock(m,p)
  }
  await Promise.all([sync(read('zhihu'),rpc),sync(read('zhihu'),rpc)])
  assert.equal(calls,1)
})

test('real CLI and loopback socket handle handshake, per-site images, chunks and receipts', {timeout: 15000}, async t => {
  const {root,write} = setup(t)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
  write('图.png', png)
  write('big.png',Buffer.concat([png,Buffer.alloc(260000)]))
  write('post.md','# 早安\n\n![图](图.png) ![重复](图.png) ![大图](big.png)')
  const server = createServer().listen(0,'127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  const token = randomUUID()
  const child = spawn(process.execPath, [cli,'sync','publish.json','--send'], {
    cwd:root,env:{...process.env,WECHATSYNC_TOKEN:token,SYNC_WS_PORT:String(port)}
  })
  t.after(() => child.kill())
  const exited = once(child,'exit')
  let output = ''
  child.stdout.on('data', data => { output += data })
  await once(child.stderr,'data')
  const connect = async key => {
    const ws = new WebSocket('ws://127.0.0.1:' + port, {origin:'chrome-extension://' + 'a'.repeat(32)})
    await once(ws,'open')
    ws.send(JSON.stringify({method:'auth',id:'auth',token:key}))
    return ws
  }
  const bad = await connect('wrong')
  assert.equal((await once(bad,'close'))[0],1008)
  const socket = await connect(token)
  const calls = []
  let platform, chunks
  socket.on('message', async data => {
    const msg = JSON.parse(data)
    assert.equal(msg.token,token)
    const p = msg.params
    calls.push(msg.method)
    let result = {}
    switch (msg.method) {
      case 'uploadImage':
        assert.equal(p.imageData,png.toString('base64'))
        result = { platform:p.platform,url:'https://example.org/'+p.platform+'/small' }
        break
      case 'uploadImage:start': platform = p.platform; chunks = []; break
      case 'uploadImage:chunk': chunks[p.chunkIndex] = p.data; break
      case 'uploadImage:complete':
        assert.equal(Buffer.from(chunks.join(''),'base64').length,260000 + png.length)
        result = { platform,url:'https://example.org/'+platform+'/big' }
        break
      default:
        if (msg.method === 'syncArticle') {
          assert.deepEqual(p.platforms,[platform])
          assert.ok(p.article.content.includes('/'+platform+'/big'))
          assert.equal(p.article.content.split('/'+platform+'/small').length,3)
        }
        result = await mock(msg.method,p)
    }
    socket.send(JSON.stringify({id:msg.id,result}))
  })
  assert.equal((await exited)[0],0)
  assert.deepEqual(JSON.parse(output).map(r=>r.state),['draft','draft'])
  assert.equal(calls.filter(x=>x==='uploadImage').length,2)
  assert.ok(!output.includes(token) && !output.includes('secret'))
})
