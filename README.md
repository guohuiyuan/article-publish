# 一稿多发 · article-publish

把一篇 Markdown 或 HTML 整理成多份图文稿件，在本机预览后，一次同步到多个平台的草稿箱。既能用作 [Codex Skill](SKILL.md)，也可以单独运行 Node.js 命令。

> 用 $article-publish 把这篇文章整理成公众号、知乎和掘金三版，保留配图和引用。公众号用短标题，掘金保留代码块。先给我看预览。

> 用 $article-publish 将刚才确认的知乎和掘金两版存为草稿，给我编辑链接。公众号这次不发。

## 安装和试跑

需要 Node.js 22 或更新版本。以下为 PowerShell 示例。

```powershell
$skill = Join-Path $HOME ".codex/skills/article-publish"
git clone https://github.com/guohuiyuan/article-publish.git $skill
npm ci --ignore-scripts --prefix "$skill"
$cli = Join-Path $skill "scripts/article.mjs"
node $cli plan "$skill/examples/publish.example.json"
```

打开输出里的 `preview` 文件，即可查看三份本地预览。预览无需浏览器扩展、Token 或平台账号。安装后在新会话里用 `$article-publish` 调用。

## 从一篇文章开始

每篇稿件单独建目录，原稿、不同版本和图片放在里面。在稿件目录运行以下命令。

```powershell
node $cli init article.md --platforms weixin,zhihu,juejin
node $cli plan publish.json
```

`init` 在原稿旁新建配置，已有文件不会被覆盖。参见[可运行的示例](examples/publish.example.json)。一份带封面和独立版本的配置如下。

```json
{
  "article": "article.md",
  "cover": "images/cover.jpg",
  "targets": {
    "weixin": {
      "title": "沿河走到老桥",
      "account": "公众号名称",
      "summary": "周六早上，我换了一条回家的路。"
    },
    "zhihu": {
      "article": "zhihu.md",
      "account": "知乎用户名",
      "topics": ["散步", "城市生活"],
      "cover": null
    }
  }
}
```

- 站点可单独指定标题、正文文件、封面、摘要和话题。站点标题优先，其次是全局标题、Markdown 顶部 YAML 的 `title` 或 HTML 的 `title`，最后是首个一级标题。开头的一级标题从正文移除，避免重复。
- 文稿和封面路径相对配置，正文图片相对各自文稿。支持 PNG、JPEG、GIF、WebP，每张最多 12 MiB。同一站点内相同图片只传一次，跨平台各自上传。外链图片保留原地址，离线预览不会请求它们，平台可能自行转存。
- 预览保留常用文章结构，过滤脚本和自定义样式。实际排版由平台编辑器决定。同步接口发送标题、HTML 正文和可选封面，摘要、话题和分类需在编辑页核对补填。

## 使用麦田填写图文

小红书、X、微信公众号和百家号可复用[麦田](https://github.com/CzzzzzzJ/mdldm-maitian)直连模式的专用浏览器。先在麦田登录并打开各站的编辑页，每站保留一个。小红书选择「上传图文」，X 使用首页发帖框。把实际账号名填入各站的 `account`，X 使用带 `@` 的用户名。

```powershell
$env:MAITIAN_HOME = Join-Path $HOME "maitian/mdldm-maitian"
node $cli maitian publish.json --only xiaohongshu,x,weixin,baijiahao
node $cli maitian publish.json --send --show
```

第一条命令检查指定的平台，配置中只需列出实际目标。第二条命令处理配置里的全部目标。`--send` 会上传本地配图并填写空白编辑器，可能触发平台自动保存。`--show` 在整批结束后仅展示一个就绪页，也可单独运行。支持 `withQuietTabs` 的麦田版本在冷启动时也能静默打开专用浏览器。旧版本建议先启动浏览器。

`ready` 表示内容已回读，仍需检查封面、摘要和创作声明。命令不会点击最终发布。遇到 `open_editor` 请先打开对应编辑页，遇到 `check_receipt` 请核对已有回执。提交后按作品管理页的实际状态登记回执，避免通过其他渠道重复投递。

## 使用 Wechatsync 连接浏览器

1. 安装 [Wechatsync 扩展](https://www.wechatsync.com/#install)，在浏览器中登录目标平台。开启扩展的同步桥接，地址填 `ws://127.0.0.1:9527`，设置独立的随机 Token。使用支持主动 Token 握手的新版扩展。不要同时运行占用同一端口的 CLI 或 MCP 服务。
2. 在运行脚本的进程环境中设置同一份 `WECHATSYNC_TOKEN`。不要写进稿件、仓库或对话。可选环境变量 `SYNC_WS_PORT` 应与扩展端口一致。PowerShell 7 中可以安全提示输入。

```powershell
$env:WECHATSYNC_TOKEN = Read-Host "本机桥接 Token" -MaskInput
node $cli accounts
```

3. 从结果选择已登录且支持草稿的平台。将 `account` 换成该平台实际用户名，也可用扩展返回的用户 ID 字符串。常用 ID 有 `weixin`、`zhihu`、`juejin`、`csdn`、`bilibili`。可用范围以本机扩展返回的列表和账号权限为准。脚本在本机监听连接，不读取浏览器 Cookie。

## 分发、核对和补发

```powershell
node $cli plan publish.json
node $cli sync publish.json --send
node $cli status publish.json
```

`sync` 省略 `--send` 时只生成本地预览。加上该参数会真实上传图片并创建远端草稿。可追加 `--only zhihu,juejin` 限定目标。脚本逐站发送，一站未登录或账号不符时跳过这一站。退出码 2 表示存在待核对站点，1 表示配置或连接等异常。

| 结果 | 如何处理 |
| --- | --- |
| `draft` | 查验编辑页、账号、图片和排版。编辑链接已去除登录参数，必要时从后台按标题查找。 |
| `logged_out`、`account_mismatch`、`unsupported` | 核对登录、账号和草稿能力，修正后用 `--only` 处理这一站。 |
| `uncertain`、`pending`、`check_receipt` | 先查草稿箱和作品管理，避免重复创建。 |
| `skipped: true`、`changed: true` | 已有回执或稿件、账号不同，核对旧版本。修改文章不会覆盖旧草稿。 |

公开投稿由 Skill 按授权在各平台页面完成，受页面能力、声明和验证流程限制。只有看到发布结果后才回填。单独运行 CLI 只同步草稿。以下命令只记录已核实的状态，不会执行远程投稿。

```powershell
# 通过网页单独创建了草稿，且项目里还没有该站回执
node $cli record publish.json zhihu draft "https://example.org/edit/123"
# 已有回执，后台显示已提交审核
node $cli mark publish.json zhihu submitted "https://example.org/manage/123"
# 已确认公开可见
node $cli mark publish.json zhihu published "https://example.org/posts/123"
```

同一工程内按平台独占回执。找到未决稿件时用 `mark publish.json zhihu draft "<链接>"`。只有核实远端没有该稿后，才用 `mark publish.json zhihu absent` 归档未决记录，再按需补发。复制文章到新目录不会带走旧目录的防重记录。预览和记录在稿件目录的 `.article-publish/`，含文章内容及账号信息，请勿公开。

## 开发与来源

运行 `npm test` 进行本地测试。用模拟扩展验证真实 WebSocket 通信、图片分片、重复提交拦截和回执状态，不使用真实平台账号。

工作流参考[麦田](https://github.com/CzzzzzzJ/mdldm-maitian)的一稿一工程和状态回填。独立实现本机桥接服务端，遵循 [Wechatsync v2 扩展协议](https://github.com/wechatsync/Wechatsync/blob/v2/packages/extension/src/mcp/client.ts)，由用户安装的扩展执行平台适配。仓库不包含这两个项目的源代码或浏览器扩展。

采用 [GNU AGPL v3](LICENSE)。
