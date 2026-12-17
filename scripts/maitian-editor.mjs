// DOM operations run only inside an explicitly selected dedicated Maitian editor.
export function edit(platform, op, data) {
  const wx = platform === 'weixin'
  if (location.host !== (wx ? 'mp.weixin.qq.com' : 'baijiahao.baidu.com')) throw Error('非目标站点')
  const title = document.querySelector(wx ? '.title-editor__input .ProseMirror' : '[data-lexical-editor=true]')
  const body = wx ? document.querySelector('.rich_media_content .ProseMirror') : document.querySelector('#ueditor_0')?.contentDocument?.body
  if (!title || !body?.isContentEditable) throw Error('编辑器尚未就绪')
  const doc = body.ownerDocument, win = doc.defaultView
  const paste = (transfer) => body.dispatchEvent(new win.ClipboardEvent('paste',{ bubbles:true, cancelable:true, clipboardData:transfer }))
  const clean = t => t.replace(/\s+/g,'')
  if (op === 'title' || op === 'text') {
    if ((op==='title' && title.innerText.trim()) || body.textContent.replace('从这里开始写正文','').trim() || body.querySelector('img')) throw Error('已有内容，跳过')
    if (op==='title') { title.focus(); document.execCommand('insertText',false,data.title); return }
    if (clean(title.innerText) !== clean(data.title)) throw Error('标题不符')
    body.focus()
    if (wx) {
      const dt = new win.DataTransfer()
      dt.setData('text/html',data.html)
      paste(dt)
    } else doc.execCommand('insertHTML',false,data.html)
    if (wx && data.summary) {
      const desc = document.querySelector('#js_description')
      if (desc && !desc.value) {
        desc.focus()
        document.execCommand('insertText',false,data.summary)
        desc.dispatchEvent(new KeyboardEvent('keyup',{bubbles:true,key:' '}))
        desc.blur()
      }
    }
  }
  if (op === 'select' || op === 'image') {
    const marker = Array.from(body.querySelectorAll('p')).find(p=>p.textContent.trim()===data.marker)
    if (!marker || title.innerText.trim() !== data.title) throw Error('图位或标题已变动')
    if (op === 'select') {
      body.focus()
      const r = doc.createRange()
      r.selectNodeContents(marker)
      const sel = doc.getSelection()
      sel.removeAllRanges()
      sel.addRange(r)
      return sel.toString()
    }
    if(doc.getSelection().toString()!==data.marker) throw Error("选区变化")
    const dt = new win.DataTransfer()
    const bytes = Uint8Array.from(atob(data.base64),s=>s.charCodeAt(0))
    dt.items.add(new win.File([bytes],data.name,{type:data.mime}))
    paste(dt)
  }
  return { title:title.innerText.trim(), text:body.textContent.trim(), images:[...body.querySelectorAll('img:not(.ProseMirror-separator)')].map(e=>[e.src.split(':')[0],e.naturalWidth]), summary:document.querySelector('#js_description')?.value }
}

export function build(job) {
  if (job.remoteImages.length) throw Error('需要本地配图')
  const images = []
  const html = job.render().content.replace(/<img\b[^>]*src="([a-f0-9]{64})"[^>]*>/g,(_,key)=>{
    const asset = job.assets.get(key)
    const marker = '【配图'+(images.length+1)+'】'
    const name = 'image-'+(images.length+1)+'.'+asset.mime.split('/')[1]
    images.push({marker,name,title:job.title,mime:asset.mime,base64:asset.data.toString('base64')})
    return marker
  })
  if (images.length !== job.images) throw Error('未识别的图片')
  return {text:{title:job.title,summary:job.summary,html},images}
}
