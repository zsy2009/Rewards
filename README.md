# 家庭积分

家庭自用的积分账本。子女记录学习、锻炼、实践等任务，按手动填写的积分增加余额。家长登录后可以查看任务，并审批兑换申请。

本机启动、手机试用和连接问题的操作步骤见项目根目录的说明。 [打开操作说明](操作说明.txt)

## 从 GitHub 获取源码

在装有 Git 的 Windows 电脑上打开 PowerShell，切换到准备存放项目的上一级目录，运行下面的命令。如果 Git 提示登录，使用有访问权限的 GitHub 账号。 [家庭积分仓库](https://github.com/zsy2009/Rewards)

```powershell
git clone https://github.com/zsy2009/Rewards.git
Set-Location .\Rewards
git status --short --branch
```

看到 `## main...origin/main` 表示已克隆成功。接下来按「本机使用」安装依赖和启动，命令中的 `D:\Rewards` 请换成实际项目路径。

## 本机使用

需要 Node.js 24 或更新版本、npm、运行中的本机 SQL Server 默认实例和 Microsoft ODBC Driver 18。应用以当前 Windows 用户的身份，通过本机共享内存连接 SQL Server 的 `FamilyRewards` 数据库。应用环境变量 `REWARDS_SQL_DATABASE` 可指定其他独立数据库。 [SQL Server 的连接方式](https://learn.microsoft.com/en-us/sql/connect/ado-net/sql/authentication-sql-server)

```powershell
Set-Location 'D:\Rewards'
npm ci
node .\src\migrate.mjs
node .\src\install-dictionaries.mjs
node .\src\server.mjs
```

首次运行时，在管理后台创建管理员账号。「系统管理」支持为子女和家长创建账号、修改昵称和删除账号，也可以发一次性邀请让对方自己设置密码。管理员可在「账号设置」修改自己的昵称。三个入口可在同一浏览器独立登录。 [管理后台](http://127.0.0.1:3210/admin/)

删除普通账号会注销该账号的会话并保留任务和兑换历史。子女账号有进行中的兑换时，需处理完这笔兑换再删除。家长可在积分页切换要查看的子女。

旧版升级后，现有子女用原账号登录，在「系统管理」选择「创建管理员」。完成后用独立账号管理。现有家长可以用原账号登录家长入口。 [子女入口](http://127.0.0.1:3210/) [家长入口](http://127.0.0.1:3210/parent/)

## 局域网试用

在服务器上用 `ipconfig` 查看连接家庭网络的网卡。用该网卡的私有 IPv4 地址设置 `REWARDS_LAN_IP`。以下命令以 `192.168.0.13` 和端口 `3210` 为例。HTTP 试用请使用独立数据库和测试账号。

1. 在项目目录创建试验数据库，以本机模式启动。访问 `http://127.0.0.1:3210/admin/` 创建管理员，再创建需要的子女和家长测试账号。

   ```powershell
   $env:REWARDS_SQL_DATABASE = 'FamilyRewardsLanTest'
   node --input-type=module -e "import { createDatabase, rewardsDatabase } from './src/sql.mjs'; await createDatabase(rewardsDatabase)"
   node .\src\server.mjs
   ```

2. 用 `Ctrl+C` 停止本机服务，在同一窗口设置内网 IP 后重启。切换模式前清除 `REWARDS_PUBLIC_ORIGIN`（如果已设置）。

   ```powershell
   $env:REWARDS_LAN_IP = '192.168.0.13'
   node .\src\server.mjs
   ```

3. 用连接同一局域网的手机或电脑打开 `http://192.168.0.13:3210/`。管理、家长和阅读书房入口分别在 `/admin/`、`/parent/` 和 `/reading/`。`/healthz` 返回 `{"ok":true}` 表示后端已响应。阅读书房安装为应用仍需要 HTTPS。

若本机能打开内网地址，其他设备无法连接，可在管理员 PowerShell 中放行家庭网段到试验端口。将示例地址、网段和端口替换为实际值，试用结束可删除这条规则。

```powershell
New-NetFirewallRule -Name FamilyRewardsLan3210 -DisplayName '家庭积分局域网试用' `
  -Direction Inbound -Action Allow -Protocol TCP -Profile Private `
  -LocalAddress 192.168.0.13 -LocalPort 3210 -RemoteAddress 192.168.0.0/24
```

## 积分和兑换

1. 子女选择任务类别，填写完成日期和时间、任务名称和积分。完成时间按北京时间记录到分钟。选择「其他」时可填写自定义类别，留空显示为「其他」。每条任务可上传一个最多 10 MB 的文件，可在记录里下载。
2. 子女申请兑换并上传申请截图。系统暂时占用相应积分，并保存申请时的人民币金额。子女可复制通知文字发给家长。家长打开系统后可从「积分兑换」看待办。
3. 家长同意或拒绝，可留下简短备注。拒绝会返还本次占用的积分。
4. 家长在付款渠道手动转账，回到系统登记转账并上传截图。
5. 子女收到款项后确认领取，上传领取截图。双方都可以在兑换详情查看时间、备注和三张截图。

系统初始比例为 1 积分等于人民币 0.10 元。「系统管理」可修改后续申请使用的比例。审批和转账登记由家长账号操作。截图支持 PNG、JPEG、WebP，每张最大 5 MB。

管理员打开「记录管理」，选择子女后可增减可用积分、编辑任务内容和积分、修改词卡，以及在转账前更改兑换积分。扣减以可用余额为限。兑换改分会按申请时的比例重算金额，同时按新金额发起家长审批。变更记录可查看操作者、时间和修改前后值。

## 外语积累

从子女入口的「记一笔 → 学习外语」新建单词卡，也可从「外语积累」进入。可选德语、英语、中文、法语、西班牙语、日语、韩语、俄语、意大利语、葡萄牙语和荷兰语。词典按已有语言对查找，缺少直接语言对时可经英语匹配。查词在本机完成，译文可以编辑或填写。

同一张单词卡上，勾选「计入新学」的外语默认依次加 1、2、3 分，以此类推。一次学三门共加 6 分，分开补学也会接着计分。规则用于之后保存的记录。中文用于释义，放在单词卡和表单的最后。已学词按语言和规范化拼写去重。复习页可先回想再展开释义，勾选一批后提交。同一张单词卡每个北京时间自然日计一次复习积分，默认每词 1 分。后台可修改首门外语积分和复习默认分，复习时可调整本批统一分值。

积分记入任务记录，单词卡、复习记录和分值规则保存在 SQL Server。词典索引可用 `node .\src\install-dictionaries.mjs` 安装在 `data\dictionaries`。

词典数据由 WikDict 提供，来源为 Wiktionary 和 DBnary，按 CC BY-SA 授权。韩英词表来自 Facebook Research 的 MUSE，按 CC BY-NC 4.0 授权。应用提取词条和候选译文并重建查询索引。 [WikDict 下载与署名](https://www.wikdict.com/page/download) [MUSE 词表](https://github.com/facebookresearch/MUSE#ground-truth-bilingual-dictionaries) [MUSE 许可](https://github.com/facebookresearch/MUSE/blob/main/LICENSE)

## 阅读书房

用子女账号进入「阅读书房」，或直接打开书房地址。现有服务升级后，运行 `npm ci` 安装新增的解析依赖，再启动 Node.js。服务启动时会在家庭积分数据库内创建阅读相关表。 [本机书房](http://127.0.0.1:3210/reading/)

- 可以导入 EPUB、TXT、PDF、MOBI、AZW、AZW3、DOCX 和 FB2，单文件最大 25 MB。TXT 支持 UTF-8、带 BOM 的 UTF-16 和 GB18030。阅读器显示提取的正文，扫描版 PDF 需要先转为可选中文字。带打开密码或 DRM 的文件需另选可读版本。
- 「网络搜书」可查询古腾堡计划的公开电子书及中文维基文库条目。古腾堡正文可从镜像获取。维基文库的分卷书籍可按具体卷或条目搜索导入。 [Gutendex](https://github.com/garethbjohnson/gutendex) [中文维基文库](https://zh.wikisource.org/)
- 导入时尽量保留原始目录。没有目录时，在阅读器内打开「目录 → AI 分章节」分析正文。AI 助读默认在服务器本地提取故事框架、剧情要点和问答相关段落，并展示出处。
- 纸质书可设置总页数、每页估算字数、当前位置和章节起始页。登记时填写读完的页码范围与实际用时，并确认每页至少读了 30 秒。

阅读电子书时，页面需要在前台连续显示满 30 秒。跳页和改书签只保存位置。有效阅读记录按次显示字数和时长，电子书可展开查看每页记录。首次有效阅读的字数跨书累积，每满 600 字加 1 分，余量留到下次。字数按文字和数字计算，标点及空格省略。读完指定章节的所有页加 10 分。同页重读会记录用时和字数，首次奖励只结算一次。

连续天数按北京时间自然日计算。第 7 天起，每 600 字为 2 分，章节为 11 分。第 14 天起，两项各再加 1 分。断读后连续天数和加成归零，已入账积分保留。阅读奖励直接记入「积分总览」的家庭积分，可按现有流程兑换。

### 网页和安卓

电脑浏览器可直接打开书房。安卓可以在 Chrome 打开这台服务的 HTTPS 书房地址，点击「安装应用」或浏览器菜单中的「添加到主屏幕」。按照下方的 Caddy 配置提供 HTTPS 入口后，在域名后使用路径 `/reading/`。两端登录同一子女账号即可同步书架、进度和积分。电子书阅读计时和积分结算需要连接家庭服务器。 [MDN 的 PWA 安装说明](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable)

### 可选的语言模型

在启动 Node.js 的环境中设置 `REWARDS_READING_AI_URL` 和 `REWARDS_READING_AI_MODEL`，可为分章、故事框架、剧情总结和问答启用语言模型。前者填支持 Chat Completions 的完整接口地址，例如 `http://127.0.0.1:11434/v1/chat/completions`。按所选服务的要求设置 `REWARDS_READING_AI_KEY`。启用后，相关原文摘录会发送到该模型，模型不可用时会使用本地文本分析。

试读封面由内置 ImageGen 生成，资源位于 `public/reading/tide-letters.webp`。

> Create finished portrait cover art, no text, for the original Chinese short story Tide Letters. A quiet coastal watchtower of whitewashed stone on a small dark evergreen headland, its little amber beacon visible over a winding channel at low tide. Sea-pine silhouettes and soft ochre dune grass near the lower edge. Rich moss and blue-green ink, warm pale cream and mist, understated copper amber. Editorial literary book jacket, hand-printed lithograph and soft gouache texture, fine grain, layered shoreline, visually sophisticated. Clear single focal point around the middle, composition readable at small thumbnail size, balanced negative space around the sky. Full bleed portrait 2:3, no letters, no numbers, no bordered mockup, no signatures or watermarks.

## 家庭 IPv6 公网访问

先在运行 Caddy 的 Windows 电脑上用 `ipconfig` 查看正在使用的网卡。它需要有全球单播 IPv6 地址，以及 IPv6 默认路由。路由器 WAN 的公网地址和电脑 LAN 的公网地址各有用途。若电脑只有 `fe80::`，在路由器查看实际收到的 DHCPv6-PD 委派前缀，然后检查 LAN 的 RA 和 SLAAC 或 DHCPv6 配置。[IPv6 家用路由器要求](https://www.rfc-editor.org/info/rfc7084/)

1. 准备一个域名或 DDNS 子域名。添加指向运行 Caddy 的电脑的 AAAA 记录，使用主机的非临时 IPv6 地址。家里公网前缀变化时同步更新 AAAA。
2. 在路由器 IPv6 入站防火墙及 Windows 防火墙中，允许到这台电脑的 TCP 443。此配置通过 443 完成 TLS-ALPN 验证。积分程序只监听 `127.0.0.1:3210`。[Caddy 自动 HTTPS](https://caddyserver.com/docs/automatic-https#tls-alpn-challenge)
3. 完成本机首次设置后，停止本机模式的程序。在 PowerShell 中填入你的域名，然后启动 HTTPS 反代模式。

   ```powershell
   Set-Location 'D:\Rewards'
   $env:REWARDS_PUBLIC_ORIGIN = 'https://rewards.example.com'
   node .\src\server.mjs
   ```

4. 在同一台电脑上安装并运行 [Caddy](https://caddyserver.com/docs/install)。另开一个 PowerShell，填入相同域名并启动反代。

   ```powershell
   Set-Location 'D:\Rewards'
   $env:REWARDS_DOMAIN = 'rewards.example.com'
   caddy validate --config .\deploy\Caddyfile --adapter caddyfile
   caddy run --config .\deploy\Caddyfile --adapter caddyfile
   ```

5. 用支持 IPv6 的外部网络打开 `https://你的域名/healthz` 和首页，验证证书和登录。家长使用公网入口的邀请链接。如果先前生成的是本机链接，可在公网入口登录后重新生成。

本机和公网模式共用同一 SQL Server 数据库。两个程序均需保持运行。若设置了自定义 `REWARDS_PORT`，需在启动 Node.js 和 Caddy 的窗口都设置该变量。

## 备份和验证

从 SQLite 升级时，停止旧服务后运行一次 `node .\src\migrate.mjs`。脚本从 `data\rewards.sqlite` 读取数据，也可通过第一个命令行参数指定本地副本。迁移到空 SQL Server 数据库后，原 SQLite 文件仍可用来核对历史。旧记录缺少完成时间时只显示日期。

通过 SQL Server Management Studio 备份 `FamilyRewards`。账号、任务、附件、兑换和截图都包含在数据库备份里。

在项目目录运行 `node --test` 可验证账号管理、任务附件、兑换与迁移。测试会创建并清理独立的临时 SQL Server 数据库。
