import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {plain,check} from '../scripts/maitian.mjs'
import {build} from '../scripts/maitian-editor.mjs'

const key='1'.repeat(64)
const j={platform:'weixin',account:'作者',title:'试读',images:1,remoteImages:[],
  render:()=>({content:'<p>开头</p><p><img src="'+key+'"></p><p>结尾</p>'}),
  assets:new Map([[key,{data:Buffer.from('abc'),mime:'image/png'}]])}
test('rich article image order and plain preview',()=>{
  const result=build(j)
  assert.equal(plain(j),'开头\n\n结尾')
  assert.equal(result.text.html,'<p>开头</p><p>【配图1】</p><p>结尾</p>')
  assert.equal(result.images[0].base64,'YWJj')
  assert.throws(()=>build({...j,remoteImages:['https://example.org']}))
})
test('never overwrite another draft or switch accounts',()=>{
  const state={account:j.account,title:j.title,text:'开头结尾',count:1,editable:true,ready:true}
  const run=opts=>check(j,{...state,...opts},plain(j))
  assert.equal(run({}),'ready')
  assert.equal(run({account:'别人'}),'check_account')
  assert.equal(run({blocked:true}),'check_account')
  assert.equal(run({count:0}),'check_media')
  assert.equal(run({title:'另一篇'}),'different_content')
  assert.equal(run({text:'别的'}),'check_body')
  assert.equal(run({title:'',text:'',count:0}),'empty')
  assert.notEqual(run({title:'',text:'',count:1}),'empty')
})

test('CLI checks all editors before showing one, including on older direct drivers', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'article-maitian-'))
  t.after(() => fs.rmSync(home, {recursive:true, force:true}))
  fs.mkdirSync(path.join(home, 'src'))
  const write = (name, content) => fs.writeFileSync(path.join(home, name), content)
  write('article.md', '# 标题\n\n正文')
  write('publish.json', JSON.stringify({
    article:'article.md', targets:{xiaohongshu:{account:'作者'}, x:{account:'@example'}}
  }))
  write('src/driver.mjs', `
    export const mode = 'direct', ensure = async () => {}, close = async () => {}
    export const calls = []
    export const adoptTabs = async re => re.test('https://x.com/home') ? [2] : [1]
    export async function evaluate(id) {
      calls.push(id)
      return {account:id===1?'作者':'@example', editable:true, ready:true,
              title:'标题', text:id===1?'正文':'标题\\n正文', count:0}
    }
  `)
  write('src/chrome-shim.mjs', `
    import {calls} from './driver.mjs'
    export const chrome = {tabs:{async update(id, options) {
      if (calls.join() !== '1,2' || id !== 1 || !options.active) throw Error('unexpected activation')
    }}}
  `)
  const cli = fileURLToPath(new URL('../scripts/article.mjs', import.meta.url))
  const run = (...args) => JSON.parse(execFileSync(process.execPath,
    [cli, 'maitian', 'publish.json', ...args], {cwd:home, env:{...process.env, MAITIAN_HOME:home}}))
  assert.equal(run().filter(r=>r.shown).length, 0)
  const result = run('--send', '--show')
  assert.deepEqual(result.map(r=>r.state), ['ready','ready'])
  assert.deepEqual(result.filter(r=>r.shown).map(r=>r.platform), ['xiaohongshu'])
})
