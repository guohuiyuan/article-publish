import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseFragment } from 'parse5'
import { status } from './distribute.mjs'
import { edit, build } from './maitian-editor.mjs'

const routes = {
  weixin: /^https:\/\/mp\.weixin\.qq\.com\/cgi-bin\/appmsg\?(?=.*\baction=edit\b)/,
  baijiahao: /^https:\/\/baijiahao\.baidu\.com\/builder\/rc\/edit(?:\?|$)/,
  xiaohongshu: /^https:\/\/creator\.xiaohongshu\.com\/publish\/publish(?:\?|$)/,
  x: /^https:\/\/x\.com\/home(?:\?|$)/
}
const normalize = s => s.replace(/[\s\u200b-\u200d\ufeff]+/g,'')
export function plain(job) {
  const visit = n => n.value ?? (n.tagName === 'br' ? '\n' : (n.childNodes || []).map(visit).join(''))
  return parseFragment(job.render().content).childNodes.map(visit).map(s=>s.trim()).filter(Boolean).join('\n\n')
}
function inspect(p) {
  const q = s=>document.querySelector(s)
  const all = s=>[...document.querySelectorAll(s)]
  const text=document.body.innerText
  if (p==='x') {
    const field=q('[data-testid="tweetTextarea_0"]')
    const btn=q('[data-testid="tweetButtonInline"]')
    return { account:'@'+q('[data-testid="AppTabBar_Profile_Link"]')?.pathname.slice(1),
      blocked:/Your account is suspended|你的账号已被冻结/.test(text), editable:!!field,
      text:field?.innerText, count:all('[data-testid="attachments"] img').length,
      ready:!!btn && !btn.disabled && btn.getAttribute('aria-disabled')!=='true' }
  }
  if (p==='xiaohongshu') {
    const title=q('input[placeholder*="填写标题"]'), body=q('.tiptap.ProseMirror')
    return { account:text.split('\n')[1], title:title?.value, text:body?.innerText,
      editable:!!title && !!body || !!q('input.upload-input[type=file]'), count:Number(text.match(/图片编辑\s*(\d+)\/\d+/)?.[1] || 0),
      ready:q('xhs-publish-btn')?.getAttribute('submit-disabled')==='false' }
  }
  const wx=p==='weixin'
  const title=q(wx?'.title-editor__input .ProseMirror':'[data-lexical-editor=true]')
  const body=wx?q('.rich_media_content .ProseMirror'):q('#ueditor_0')?.contentDocument?.body
  const copy=body?.cloneNode(true)
  if (!wx) copy?.querySelectorAll('.bjh-image-container, .bjh-image-caption').forEach(e=>e.remove())
  const images=[...(body?.querySelectorAll('img:not(.ProseMirror-separator)')||[])]
  return { account:wx?text.split('导入').at(-1).trim().split('\n')[0]:null,
    editable:!!title && !!body?.isContentEditable, title:title?.innerText,
    text:copy?.textContent.replace(/^从这里开始写正文/,''), count:images.length,
    ready:images.every(e=>/^https?:/.test(e.src) && e.naturalWidth>0) &&
      (wx?!!q('.js_cover_preview_new')?.style.backgroundImage:!!q('img[class*="coverImg"]')?.naturalWidth) }
}

export function check(job, state, expected) {
  if (!job.account || state.account!==job.account || state.blocked) return 'check_account'
  if (!state.editable) return 'check_editor'
  if (!(state.title || normalize(state.text || '') || state.count)) return 'empty'
  if (job.platform!=='x' && state.title!==job.title) return 'different_content'
  if (normalize(state.text || '')!==normalize(expected)) return 'check_body'
  if (state.count!==job.images || !state.ready) return 'check_media'
  return 'ready'
}

async function fill(driver, chrome, id, job, call, expected) {
  const p=job.platform, data=build(job)
  if (p==='weixin'||p==='baijiahao') {
    await call(edit,p,'title',data.text)
    await driver.sleep(400)
    await call(edit,p,'text',data.text)
    await driver.sleep(900)
    for (const [n,img] of data.images.entries()) {
      await call(edit,p,'select',{title:job.title,marker:img.marker})
      await driver.sleep(350)
      await call(edit,p,'image',img)
      for (let k=0; ; k++) {
        await driver.sleep(600)
        const s=await call(edit,p,'check',null)
        if (s.images.length===n+1 && s.images.every(([scheme,w])=>scheme.startsWith('http') && w>0) && !s.text.includes(img.marker)) break
        if (k>=30) throw Error('请检查图位 '+(n+1))
      }
    }
    return
  }
  if (p==='x' && job.images>4) throw Error('X 最多四张图')
  const selector=p==='x'?'input[data-testid="fileInput"]':'input.upload-input[type=file]'
  if (job.images) {
    const send=(method,params={})=>chrome.debugger.sendCommand({tabId:id},method,params)
    const {root}=await send('DOM.getDocument')
    const {nodeIds}=await send('DOM.querySelectorAll',{nodeId:root.nodeId,selector})
    if(nodeIds.length!==1) throw Error('未找到唯一上传入口')
    const files=[...job.render().content.matchAll(/<img\b[^>]*src="([a-f0-9]{64})"/g)].map(m=>job.assets.get(m[1]).filename)
    await send('DOM.setFileInputFiles',{nodeId:nodeIds[0],files})
    await driver.sleep(2500)
  }
  if (p==='x') {
    await call(()=>document.querySelector('[data-testid="tweetTextarea_0"]').focus())
    await chrome.debugger.sendCommand({tabId:id},'Input.insertText',{text:expected})
  } else await call((title,text)=>{
    const targets=[[document.querySelector('input[placeholder*="填写标题"]'),title],[document.querySelector('.tiptap.ProseMirror'),text]]
    if (targets.some(([el])=>!el||el.value||el.innerText.trim())) throw Error('已有内容')
    for(const [el,value] of targets){el.focus();document.execCommand('insertText',false,value);el.blur()}
  },job.title,expected)
}

export async function maitian({root,jobs},{send,show}) {
  const home=process.env.MAITIAN_HOME || path.join(os.homedir(),'maitian','mdldm-maitian')
  const module=name=>import(pathToFileURL(path.join(home,'src',name+'.mjs')))
  const driver=await module('driver')
  const { chrome, withQuietTabs = fn => fn() } = await module('chrome-shim')
  if(driver.mode!=='direct')throw Error('需要麦田专用浏览器')
  const results=[]
  try {
    const ready = []
    await withQuietTabs(async () => {
      await driver.ensure()
      for (const job of jobs) {
        const p=job.platform, receipt=status(root,job)
        const result={platform:p}
        results.push(result)
        try {
          if (!Object.hasOwn(routes,p)||!job.account) {result.state='check_target';continue}
          if(receipt.changed||!['not_sent','draft'].includes(receipt.state)){result.state='check_receipt';continue}
          const ids=await driver.adoptTabs(routes[p])
          if(ids.length!==1){result.state=ids.length?'multiple_editors':'open_editor';continue}
          const id=ids[0]
          const call=(fn,...args)=>driver.evaluate(id,'('+fn+')(...'+JSON.stringify(args)+')')
          let account
          if(p==='baijiahao') {
            const [main]=await driver.adoptTabs(/^https:\/\/baijiahao\.baidu\.com\/(?:\?|$|builder\/rc\/content)/)
            const homeTab=main || (await chrome.tabs.create({url:'https://baijiahao.baidu.com/',active:false})).id
            try {
              for(let k=0;k<15&&!account;k++){
                if(k || !main)await driver.sleep(400)
                account=await driver.evaluate(homeTab,'document.body?.innerText.match(/Hi，([^\\n]+)，你好/)?.[1]')
              }
            } finally {if(!main)await chrome.tabs.remove(homeTab)}
          }
          const expected=(p==='x'?job.title+'\n':'')+plain(job)
          async function verify(){
            const s=await call(inspect,p)
            if(p==='baijiahao')s.account=account
            result.images=s.count
            return check(job,s,expected)
          }
          result.state=await verify()
          if(send && result.state==='empty' && receipt.state==='not_sent'){
            await fill(driver,chrome,id,job,call,expected)
            await driver.sleep(1200)
            result.state=await verify()
          }
          if (result.state === 'ready') ready.push({id, result})
        } catch(e) {result.state='check_editor';result.detail=e.message.split('\n')[0].replace(/https?:\S+/g,'[URL]').slice(0,100)}
      }
    })
    // Keep compatibility with direct drivers that only implement tabs.update.
    if (show) {
      for (const {id, result} of ready) {
        try {
          await chrome.tabs.update(id, {active:true, review:true})
          result.shown = true
          break
        } catch { result.state = 'check_editor' }
      }
    }
    return results
  } finally {await driver.close()}
}
