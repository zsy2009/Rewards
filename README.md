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

首次运行时，在 Windows 启动器生成管理入口密码，再从本机首页的「关于软件」进入管理员创建页。具体步骤见下文。创建管理员后，可通过「系统管理」为子女和家长创建账号、修改昵称和删除账号，也可以发一次性邀请让对方自己设置密码。管理员可在「账号设置」修改自己的昵称。子女、家长和管理员可在同一浏览器独立登录。 [本机首页](http://127.0.0.1:3210/)

删除普通账号会注销该账号的会话并保留任务和兑换历史。子女账号有进行中的兑换时，需处理完这笔兑换再删除。家长可在积分页切换要查看的子女。

从旧版迁移且尚未创建独立管理员时，原子女管理员先用原账号登录，再通过「关于软件」验证管理入口密码。看到「创建独立管理员」后填写新账号。现有家长可以用原账号登录家长入口。 [子女入口](http://127.0.0.1:3210/) [家长入口](http://127.0.0.1:3210/parent/)

### 管理入口和密码

1. 在运行后端的 Windows 电脑上打开「家庭积分启动器 → 管理入口密码」。启动器会自动生成初始密码。勾选「显示密码」可查看。旧版启动器按「万吉」一节重新安装。
2. 安卓点「更多 → 关于软件」。电脑登录后点左侧的「关于软件」，也可以在登录页直接打开。连点版本号五下，输入入口密码后点「验证并继续」。
3. 页面显示「管理员登录」后，使用管理员账号登录。首次在本机初始化数据库时，这一步会显示「创建管理员账号」。管理员退出登录时，入口同时锁定。
4. 要更换入口密码，在 Windows 面板输入两次新密码并点「保存新密码」。新密码立即生效，已经打开的管理页在下次访问时需要重新验证。

Windows 启动器用当前 Windows 账号保护可查看的密码，后端在 `data/admin-entry.json` 中读取密码校验值。换电脑或换 Windows 账号后，可在启动器设置新密码。

## 局域网试用

在服务器上用 `ipconfig` 查看连接家庭网络的网卡。用该网卡的私有 IPv4 地址设置 `REWARDS_LAN_IP`。以下命令以 `192.168.0.13` 和端口 `3210` 为例。HTTP 试用请使用独立数据库和测试账号。

1. 在项目目录创建试验数据库，以本机模式启动。打开本机首页，按「管理入口和密码」一节创建管理员，再创建需要的子女和家长测试账号。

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

3. 用连接同一局域网的手机或电脑打开 `http://192.168.0.13:3210/`。家长和阅读书房入口分别在 `/parent/` 和 `/reading/`。管理入口在「关于软件」内。`/healthz` 返回 `{"ok":true}` 表示后端已响应。阅读书房安装为应用仍需要 HTTPS。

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

用子女账号进入「阅读书房」，或直接打开书房地址。首次安装按「本机使用」运行 `npm ci`。更新后重启 Node.js，启动时会更新家庭积分数据库中的阅读表结构。 [本机书房](http://127.0.0.1:3210/reading/)

- 可以导入 EPUB、TXT、PDF、MOBI、AZW、AZW3、DOCX 和 FB2，单文件最大 25 MB。TXT 支持 UTF-8、带 BOM 的 UTF-16 和 GB18030。阅读器显示提取的正文，扫描版 PDF 需要先转为可选中文字。带打开密码或 DRM 的文件需另选可读版本。
- 在「网络搜书」点「本机书库」，可直接查看 Windows 已经保存的公开书籍正文。也可输入书名，选择本机书库、古腾堡计划或中文维基文库。在线书源连接异常时，页面会显示对应书源的状态，并继续显示可用的结果。「导入电子书」可从设备选取已有文件。 [Gutendex](https://github.com/garethbjohnson/gutendex) [中文维基文库](https://zh.wikisource.org/)
- 点「加入书架」后，Windows 后端会获取正文。古腾堡可从镜像下载，维基文库的总目录会按顺序获取章节正文。长篇可能需要几分钟。部分章节暂时取不到时，可重试或按具体卷名、章节名搜索。成功取得的公开正文会存到 `data\reading-library`，读书时由 Windows 后端提供。 [MediaWiki 正文接口](https://www.mediawiki.org/wiki/API:Parsing_wikitext)
- 导入时尽量保留原始目录。没有目录时，在阅读器内打开「目录 → AI 分章节」分析正文。AI 助读默认在服务器本地提取故事框架、剧情要点和问答相关段落，并展示出处。
- 纸质书可设置总页数、每页估算字数、当前位置和章节起始页。登记时填写读完的页码范围与实际用时，并确认每页至少读了 30 秒。
- 在「我的书架」找到电子书或纸质书，点右侧「删除」，再点「确认删除」。同账号的各设备都会从书架移出这本书，历史阅读记录和已得积分仍可查看。要继续读，切换到「已删除」，点「恢复」，原书签和阅读进度会一并恢复。

打开电子书后，每页在前台连续读满 30 秒就会自动保存。读完点「书架」，再打开「阅读记录」，可以查看本次阅读的字数和积分。点「逐页记录」可以核对实际读到的页码。App 意外关闭时，已经保存的页数、字数和积分会保留。

同一次阅读获得的积分在家庭积分的「任务记录」里合成一条。备注会写明实际读到的页码范围和总字数，有目录时还会按目录顺序显示章节编号，例如「第 1–3 页 · 第 1 章 · 920 字」。有跳页时，备注会分段显示实际读到的页码。纸质书按每次提交的阅读范围记录。

首次有效阅读的字数跨书累积，每满 600 字加 1 分，余量留到下次。字数按文字和数字计算，标点及空格省略。读完指定章节的所有页加 10 分。同页重读会记录用时和字数，首次奖励只结算一次。

连续天数按北京时间自然日计算。第 7 天起，每 600 字为 2 分，章节为 11 分。第 14 天起，两项各再加 1 分。断读后连续天数和加成归零，已入账积分保留。阅读奖励直接记入「积分总览」的家庭积分，可按现有流程兑换。

### 网页和安卓

书架、书签、阅读记录和积分自动保存到当前子女账号。电脑浏览器或家庭积分安卓 App 已登录子女账号时，从「阅读书房」入口直接打开即可。换设备或首次从另一个 App 进入时，登录同一子女账号即可接着读。书架回到前台时会立即检查更新，保持打开时约每 30 秒检查一次。电子书阅读计时和积分结算需要连接家庭服务器。

在安卓 Chrome 中，可把 HTTPS 地址下的 `/reading/` 添加到主屏幕，方便下次打开。 [MDN 的 PWA 安装说明](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable)

### 可选的语言模型

在启动 Node.js 的环境中设置 `REWARDS_READING_AI_URL` 和 `REWARDS_READING_AI_MODEL`，可为分章、故事框架、剧情总结和问答启用语言模型。前者填支持 Chat Completions 的完整接口地址，例如 `http://127.0.0.1:11434/v1/chat/completions`。按所选服务的要求设置 `REWARDS_READING_AI_KEY`。启用后，相关原文摘录会发送到该模型，模型不可用时会使用本地文本分析。

试读封面由内置 ImageGen 生成，资源位于 `public/reading/tide-letters.webp`。

> Create finished portrait cover art, no text, for the original Chinese short story Tide Letters. A quiet coastal watchtower of whitewashed stone on a small dark evergreen headland, its little amber beacon visible over a winding channel at low tide. Sea-pine silhouettes and soft ochre dune grass near the lower edge. Rich moss and blue-green ink, warm pale cream and mist, understated copper amber. Editorial literary book jacket, hand-printed lithograph and soft gouache texture, fine grain, layered shoreline, visually sophisticated. Clear single focal point around the middle, composition readable at small thumbnail size, balanced negative space around the sky. Full bleed portrait 2:3, no letters, no numbers, no bordered mockup, no signatures or watermarks.

## 家庭积分安卓 App

安装包适用于 Android 8.0 或更新版本。家人安装「家庭积分-开通版.apk」后，复制发来的开通码，打开 App 点「开通」。看到登录页后，选自己的账号入口，用家庭积分账号登录。以后打开 App 会自动连接。

手机可在底部点「记一笔」，从「更多」进入外语、阅读和其他功能。家长从「兑换」处理申请。需要调整连接时，在「更多 → 连接设置」操作。安卓 1.4.0 起，「关于软件」显示手机已安装 App 的版本号和版本编号。

### 从 GitHub 下载通用版

已开通的手机可以直接安装通用版更新。第一次通过开通码连接的家人，使用管理员发来的配套安装包和开通码。

1. 在安卓手机的浏览器登录有仓库访问权限的 GitHub 账号，打开最新版本页面。 [GitHub Release](https://github.com/zsy2009/Rewards/releases/latest)
2. 在「Assets」中点 APK 文件，例如 `FamilyRewards-1.4.0.apk`。
3. 下载完成后，在手机的「文件」中打开 APK，按提示覆盖安装。原有连接会继续使用。
4. 打开「家庭积分」，点「更多 → 关于软件」，核对版本号与下载页面一致。

### 在 Windows 构建安装包

安装 JDK 21、Android SDK Platform 36 和 Build-Tools 36.0.0。脚本可从 `JAVA_HOME` 和 `ANDROID_HOME` 读取路径，也可使用 `-JavaHome` 和 `-SdkRoot`。当前电脑的构建工具在 `data\android-tools`。首次构建会下载并校验 SSH 与 WebView 依赖。 [Android SDK 工具](https://developer.android.com/tools) [JSch](https://github.com/mwiede/jsch) [AndroidX WebKit](https://developer.android.com/jetpack/androidx/releases/webkit)

```powershell
Set-Location 'D:\Rewards'
.\android\Build-Apk.ps1 -ServerUrl 'https://rew.httpstakanashihoshino.org:8443'
```

输出 `android\build\家庭积分.apk` 后，把 APK 传到手机，在「文件」中打开并安装。这是通用版。首次打开自动尝试 `-ServerUrl` 指定的 HTTPS 地址，手机需要能直接访问该地址。签名资料存放在 `data\android-signing`，其中密码文件由当前 Windows 账号保护。以后构建更新版时使用同一签名，提高 `android/app/src/main/AndroidManifest.xml` 的 `versionCode`，并修改 `versionName`。

### 为家人制作开通版

在运行后端的 Windows 电脑打开「家庭积分启动器 → 开通码管理」。初次使用时，点「初次设置」。在阿里云轻量应用服务器的「命令助手 → 执行命令」选 Shell，运行已复制的设置命令。看到「开通码管理已就绪」后回面板点「刷新」。此步骤在服务器增加专用的开通管理账号，复用现有 SSH 22 端口。Windows 需要具备上文的 APK 构建环境。

1. 填入家人容易辨认的手机名称，点「生成开通码」。成功后选中该手机，点「打开安装包位置」取得 APK，再点「复制开通码」。把 APK 和配套的码分别发给使用者，码用私聊发送。等待开通时可以在面板点「重试开通」。
2. 点「刷新」查看哪些授权有连接、最近连接时间，以及超过 30 天未连接的授权。使用情况来自阿里云的 SSH 连接记录。服务器会保留已经查到的最近连接时间。
3. 选中确定要停用的手机，点「撤销开通」并确认。该手机的中转连接会断开。旧的手动导入和早期开通包一并显示为「旧版共享开通」，撤销这一项前，请给仍在使用旧版的手机各发一套新的开通包。

手机名称重复时，列表会加上「（2）」「（3）」等编号。每项都有独立的安装包和授权。同一台手机需要重新接收开通码时，选中它已有的记录并点「复制开通码」。

每次生成得到一套 APK 和配套的码，使用者第一次开通后可安装同签名的通用版更新。持有同一套 APK 和码的手机共用这项授权，撤销时会一起断开。

需要用已授权的旧连接文件手动打包时，可在 Windows 项目目录运行下列命令。

```powershell
Set-Location 'D:\Rewards'
.\android\Build-Apk.ps1 -RelayProfile '.\data\relay\家庭积分-阿里云连接-android.json'
```

命令会显示 `data\relay\开通版-…` 中 APK 和 `开通码.txt` 的路径。把 APK 发给对应的家人，再私下发开通码文本。APK 内的连接文件由该码加密。手机首次连接成功后可继续安装同签名的通用版更新，已保存的连接可继续使用。

### 归档版本和推送升级通知

1. 在运行家庭积分的 Windows 主机上，在构建通用版的命令末尾加 `-PrepareRelease`。脚本会核对 APK 的包名和签名，将版本归档到 `data\app-updates\releases`。要补录已有的本机签名通用版，可运行 `.\android\Build-Apk.ps1 -ArchiveApk '.\android\build\家庭积分.apk'`。同一个版本编号对应一个归档安装包。
2. 打开「家庭积分启动器」，点「更新控制面板 → 刷新版本」。从列表选择要发给手机的版本，可填升级说明，再点「推送升级通知」。看到「已推送」和顶部的当前版本后，通知已生效。可以点「撤回通知」撤回。
3. 安卓 App 连接成功后检查更新。已安装版本编号低于通知里的版本时，App 启动会显示「发现新版本」。点「下载更新」并选保存位置，看到已保存提示后，在手机「文件」中打开 APK，按系统提示安装。点「稍后」可继续使用。
4. 若连接更新服务失败，App 显示「检查更新失败」，跳过本次检查并继续原来的启动流程。检查更新从 1.1.0 开始支持，使用 1.0.0 的手机需先手动安装新版。

更新检查和 APK 下载使用现有家庭积分的 HTTPS 入口。通知归档和控制面板在 Windows 主机上，启用时需用更新后的「家庭积分启动器」和后端。按「万吉」一节的命令重装启动器前，从托盘退出旧版，安装完再打开。

### 阿里云公网 IPv4 中转

手机连接 `47.100.163.218:22`，用 SSH 将 App 的 HTTPS 连接转发到该服务器的 `127.0.0.1:13210`。Windows 通过另一条 SSH 连接把它转发到万吉的本机 `[::1]:8443`。手机仍校验万吉的域名证书，登录后使用本机的 `FamilyRewards` 数据库。阿里云只须开放现有的 TCP 22，手机侧无需解析积分域名。 [阿里云命令助手](https://www.alibabacloud.com/help/zh/simple-application-server/user-guide/use-command-assistant)

1. 在阿里云「轻量应用服务器 → 命令助手 → 执行命令」选择 Shell，用 `ssh-keygen -lf /etc/ssh/ssh_host_ecdsa_key.pub` 查询实例的 SSH 主机指纹。记录 `SHA256:` 开头的指纹。
2. 在 Windows PowerShell 生成本机与手机的公钥，以及手机连接文件。将参数中的示例指纹替换为控制台查到的值。给其他家人的手机生成文件时，加 `-DeviceName` 指定独立名称。

   ```powershell
   Set-Location 'D:\Rewards'
   .\deploy\aliyun\Prepare-Relay.ps1 -ServerIpv4 '47.100.163.218' -HostFingerprint '控制台显示的指纹'
   ```

3. 在阿里云用命令助手执行 `deploy/aliyun/Install-Relay.sh` 的内容。可在 Shell 脚本中用 `bash -s -- 'Windows 公钥整行' '手机公钥整行' <<'RELAY_SCRIPT'`，随后粘贴安装脚本的全文，最后单独加一行 `RELAY_SCRIPT`。执行成功显示 `Family Rewards relay accounts are ready.`。本机首次部署可直接粘贴 `data\relay\阿里云部署命令.sh` 的全部内容。
4. 在 Windows 双击「家庭积分启动器」并保持万吉运行，确认「Rewards 后端」「SQL Server」和「万吉 HTTPS」正常。再打开 PowerShell，用下面的命令启动后台中转并查看状态。

   ```powershell
   Set-Location 'D:\Rewards'
   .\deploy\aliyun\Manage-Relay.ps1 -Action Start
   .\deploy\aliyun\Manage-Relay.ps1 -Action Status
   ```

5. 给家人开通时用「开通码管理」面板生成安装包和开通码。看到登录页表示已通过中转连到 Windows。可关闭手机 Wi-Fi 后，用现有账号验证。已有连接文件也可以在「连接设置 → 导入阿里云连接」中使用。如果收到邀请或兑换通知，用「打开邀请或兑换链接」粘贴。

后台中转在当前 Windows 登录会话运行，PowerShell 窗口可以关闭。SSH 断开后，每隔 5 秒尝试重连。用 `.\deploy\aliyun\Manage-Relay.ps1 -Action Stop` 停止中转。Windows 重启或注销后，重新登录并按第 4 步启动。日志在 `data\relay\background.log` 和 `data\relay\background-error.log`。在其他服务器上部署时，用 `-ServerIpv4` 指定地址。

需要在前台排查时，先停止后台中转，再运行 `.\deploy\aliyun\Start-Relay.ps1 -ServerIpv4 '47.100.163.218' -KeepConnected`。在前台窗口按 `Ctrl+C` 停止。连接文件包含该设备的 SSH 凭据，传到自己的手机并成功导入后，可从手机的下载目录移除文件。 [OpenSSH 端口转发选项](https://man.openbsd.org/sshd_config)

## 家庭 IPv6 公网访问

### Caddy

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

### 万吉

在安装万吉的同一台 Windows 电脑上运行正式后端。首次安装启动器时，用具有项目数据库访问权限的 Windows 账号打开 PowerShell。安装需要 .NET 10 SDK、已安装项目依赖的 Node.js 24 或更新版本环境，以及运行中的本机 SQL Server。

```powershell
Set-Location 'D:\Rewards'
.\deploy\windows\Install-Launcher.ps1
```

安装脚本生成桌面的「家庭积分启动器」快捷方式。升级时先在托盘点「停止后端并退出」，然后重新运行安装脚本。如果 Node.js 未加入 `PATH`，安装时加 `-NodePath 'node.exe 的完整路径'`。在其他部署环境中可用 `-PublicOrigin` 指定域名 HTTPS 入口，用 `-BackendPort` 指定万吉转发的本地端口。本机使用 `8443` 和 `3210`。

登录 Windows 后双击快捷方式。启动器启动 `FamilyRewards` 的反代后端，并且每 30 秒检查后端响应、SQL Server 查询、万吉本机 HTTPS、公网 AAAA 记录和 IPv6 出网。「检查公网入站」使用 Globalping 的境内节点检查 IPv6 连接和证书。关闭或最小化状态窗口后可从系统托盘重新打开。「停止后端」只操作启动器启动的后端，日志在 `data/launcher-backend.log`。「管理入口密码」用于查看和更换入口密码。

首次设置万吉或需要排查某项状态时，按下面的配置核对。万吉和 SQL Server 需要处于运行状态。

也可以在 PowerShell 中手动启动相同的反代后端。

```powershell
Set-Location 'D:\Rewards'
$env:REWARDS_LAN_IP = ''
$env:REWARDS_SQL_DATABASE = 'FamilyRewards'
$env:REWARDS_PORT = '3210'
$env:REWARDS_PUBLIC_ORIGIN = 'https://rew.httpstakanashihoshino.org:8443'
node .\src\server.mjs
```

1. 在万吉本机面板的「SSL/TLS证书」查看 `Rewards IPv6` 证书。它使用 Cloudflare DNS 验证向 ZeroSSL 申请，证书覆盖 `rew.httpstakanashihoshino.org`。 [万吉证书说明](https://lucky666.cn/docs/modules/ssl/)
2. 在「Web服务」的 `HTTPSM` 规则中启用 `Rewards` 反代子规则。`HTTPSM` 监听 IPv6 的 TCP `8443`，子规则把 `rew.httpstakanashihoshino.org` 转发到 `http://127.0.0.1:3210`。保留原始 `Host`（含端口），在子规则的「后端请求头」设置／覆盖 `X-Forwarded-Proto` 为 `https`。 [万吉 Web 服务说明](https://lucky666.cn/docs/modules/web/)
3. Cloudflare 的 `rew` 记录为 `AAAA`，代理状态为「仅 DNS」。万吉的「动态域名」在现有 Cloudflare IPv6 任务中同步 `rew.httpstakanashihoshino.org`，记录内容为 `{ipv6Addr}`，按网卡当前的公网 IPv6 更新。
4. 从外部 IPv6 网络打开 `https://rew.httpstakanashihoshino.org:8443/healthz`，确认浏览器信任证书并显示 `{"ok":true}`，再用家庭账号登录首页或 `/reading/`。访问地址须带 `:8443`，万吉和后端进程都需保持运行。

## 备份和验证

从 SQLite 升级时，停止旧服务后运行一次 `node .\src\migrate.mjs`。脚本从 `data\rewards.sqlite` 读取数据，也可通过第一个命令行参数指定本地副本。迁移到空 SQL Server 数据库后，原 SQLite 文件仍可用来核对历史。旧记录缺少完成时间时只显示日期。

通过 SQL Server Management Studio 备份 `FamilyRewards`。账号、任务、附件、兑换和截图都包含在数据库备份里。安卓版本归档和当前通知在 `data/app-updates`，可随同安卓签名资料单独备份。

在项目目录运行 `node --test` 可验证账号管理、任务附件、兑换与迁移。测试会创建并清理独立的临时 SQL Server 数据库。
