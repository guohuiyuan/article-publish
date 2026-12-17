import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { withExtension } from './bridge.mjs'
import { readPlan, preview } from './prepare.mjs'
import { accounts, sync, status, mark, recordBrowser } from './distribute.mjs'

const usage = [
  'node scripts/article.mjs init <article.md|article.html> --platforms zhihu,juejin',
  'node scripts/article.mjs accounts',
  'node scripts/article.mjs maitian <publish.json> [--only x,xiaohongshu,weixin,baijiahao] [--send] [--show]',
  'node scripts/article.mjs plan|status|sync <publish.json> [--only zhihu,juejin] [--send]',
  'node scripts/article.mjs mark <publish.json> <platform> <draft|submitted|published|absent> [url]',
  'node scripts/article.mjs record <publish.json> <platform> <draft|submitted|published> <url>'
].join('\n')

async function main() {
  const { values, positionals: [cmd, file, ...args] } = parseArgs({
    allowPositionals: true, options: {
      platforms: {type: 'string'}, only: {type: 'string'}, send: {type: 'boolean'}, show: {type:'boolean'}, help: {type: 'boolean'}
    }
  })
  if (!cmd || values.help) return console.log(usage)
  const manual = ['record','mark'].includes(cmd)
  if ((cmd !== 'maitian' && values.show) || (!['sync','maitian'].includes(cmd) && values.send) || (cmd !== 'init' && values.platforms !== undefined) ||
      (values.only !== undefined && !['plan','sync','status','maitian'].includes(cmd)) ||
      (!manual && args.length)) throw Error(usage)
  if (cmd === 'accounts' && !file) return withExtension(accounts)
  if (!file) throw Error(usage)
  if (cmd === 'init') {
    const article = fs.realpathSync(file)
    const filename = path.join(path.dirname(article), 'publish.json')
    const ids = values.platforms?.split(',').map(s => s.trim())
    if (!ids?.length || ids.some(id => !/^[a-z0-9][a-z0-9_-]*$/.test(id)) || new Set(ids).size !== ids.length) {
      throw Error('请使用 --platforms 指定不同的平台 ID')
    }
    const plan = { article: path.basename(article), targets: Object.fromEntries(ids.map(id => [id, {}])) }
    fs.writeFileSync(filename, JSON.stringify(plan, null, 2) + '\n', { flag: 'wx' })
    return { filename }
  }
  if (!manual && !['plan','sync','status','maitian'].includes(cmd)) throw Error(usage)
  if (manual && (args.length !== (args[1] === 'absent' ? 2 : 3) || args[0].includes(','))) throw Error(usage)
  const { root, jobs } = readPlan(file, manual ? args[0] : values.only)
  if (cmd === 'maitian') {
    const {maitian} = await import('./maitian.mjs')
    const results = await maitian({root,jobs},values)
    if (results.some(r=>r.state!=='ready')) process.exitCode=2
    return results
  }
  if (cmd === 'record') return recordBrowser(root, jobs[0], args[1], args[2])
  if (cmd === 'mark') return mark(root, jobs[0], args[1], args[2])
  if (cmd === 'status') return jobs.map(job => status(root, job))
  if (cmd === 'plan' || !values.send) return jobs.map(j => ({
    platform: j.platform, title: j.title, account: j.account, characters: j.characters,
    inlineImages: j.images, localFiles: j.assets.size, remoteImages: j.remoteImages.length,
    topics: j.topics, preview: preview(root, j), state: 'local_only', receipt: status(root, j)
  }))
  if (jobs.some(j => !j.account)) throw Error('请先运行 accounts 并在每个目标中填写 account')
  const results = await withExtension(rpc => sync({ root, jobs }, rpc))
  if (results.some(r => r.changed || !['draft','submitted','published'].includes(r.state))) process.exitCode = 2
  return results
}

try {
  const result = await main()
  if (result) console.log(JSON.stringify(result, null, 2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
