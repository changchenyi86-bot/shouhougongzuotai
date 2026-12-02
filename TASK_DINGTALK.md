# 任务单：钉钉群消息接入（后端）

> 派给本机 Codex。只改 `backend/app/`（含新包 `backend/app/channels/dingtalk/`）和 `backend/tests/`。不改 `web/`、`windows-agent/`、`backend/Dockerfile`、部署文件（这些 Claude 来改）；不提交 git（沙箱 .git 只读，交回时由 Claude 取 diff）。不联网、不装 dws：测试一律用假的命令执行器和手写 JSON。
> 基于 main 69c823a（#84）。飞书接入（`app/channels/feishu/`、`send_queue._enqueue_feishu/_send_feishu/_recall_feishu`、`tests/test_feishu*.py`）是最接近的参照，**先读它再写**。飞书相关代码和测试一行都不要动坏。

## 0. 背景（先读）

钉钉的机器人在群里只能收到 @ 它的消息，收不到全部消息，所以不用机器人。改用钉钉官方开源命令行工具 **dws**（DingTalk Workspace CLI，github.com/DingTalk-Real-AI/dingtalk-workspace-cli，v1.0.70）以**一个钉钉账号本人的身份**工作，和企业微信「专用客服号 + 会话存档」是同一个思路：

- 收：`dws event +listen-im --kind all-group -f ndjson --flatten` 是个常驻进程，这个账号所在的所有群里别人发的每条消息实时一行 JSON 打到 stdout（自己发的不会推回来）；状态和诊断打到 stderr，就绪时 stderr 有一行 `[event] ready ...`。
- 补漏/补历史：`dws chat message list --group <cid> --time "yyyy-MM-dd HH:mm:ss" --direction newer --limit 100 --format json`，`hasMore=true` 时用结果里最后一条的 createTime 作下次 `--time`。
- 群列表：`dws chat +my-groups --page-all --format json`；群成员：`dws chat +chat-members-list --conversation-id <cid> --format json`。
- 发（以本人身份）：`dws chat message send --conversation-id <cid> --content <文字> --idempotency-key <键> --ai-tag=false --format json` → 返回 `openTaskId`；再 `dws chat message query-send-status --open-task-id <id> --format json` 拿 `openMessageId`。@ 人：`--at-open-dingtalk-ids id1,id2`，正文里写 `<@id1>` 占位符。文件/图片：`--msg-type file --file <本地路径>`（图片也按可下载附件发）。正文按 Markdown 渲染：**单个换行不换行**，要把 `\n` 换成「两个空格+\n」。
- 撤回：`dws chat message recall --conversation-id <cid> --msg-id <openMessageId> --format json`。
- 下载图片/文件：`dws chat message download-media --type mediaId --resource-id <mediaId> --message-id <openMessageId> --open-conversation-id <cid> --output <完整文件路径>`。
- 登录：`dws auth login --device`（无浏览器的设备码流程：输出里有一个网址和一个码，用户用钉钉账号在手机或浏览器上确认，确认完进程退出 0）。`dws auth status --format json` 看登录状态。登录态存在 `$HOME/.dws` 和 `$HOME/.local/share/dws-cli`。
- 跨组织（客户企业的外部群）拉消息可能要先授权一次：`dws chat data-auth cross-org --all --grant-type permanent --format json`。

**重要：dws 各命令 `--format json` 的输出结构文档里没写全，我们还没拿到真实样本**（要等用户开通权限、登录后才有）。所以：
- 所有解析写成「宽松取值」：一个小工具 `pick(d, *keys)` 按顺序取第一个存在的键，同时兼容驼峰和下划线（如 `openConversationId`/`conversation_id`/`conversationId`/`cid`）；列表可能在顶层、`data`、`result`、`data.items`、`result.messages`、`messages`、`groups`、`members` 等位置，写一个 `items(obj, *names)` 统一找。
- 解析不了的字段记 debug 日志，不抛异常；整条消息解析不了就跳过并记 warning（带消息 id，不带正文）。
- 测试里的样本 JSON 按下面「字段约定」手写；真实样本来了 Claude 再补兼容。

字段约定（写测试样本用，解析时都要兼容）：
- 事件（`--flatten`）：`type`、`event_id`、`message_id`、`conversation_id`、`sender`（显示名）、`sender_open_dingtalk_id`、`content`（字符串，可能是纯文字，也可能是 JSON 字符串）、`msg_type`/`message_type`（可能没有）、`create_time`（毫秒）、`quoted_message`（可选）、`conversation_title`/`conversation_name`（可能没有）。
- 历史消息：`openMessageId`/`messageId`、`openConversationId`、`senderOpenDingTalkId`/`senderId`、`senderNick`/`senderName`、`msgType`（text/markdown/richText/picture/image/file/video/audio/link/interactiveCard/…）、`content`（字符串或对象；文字在 `text`/`content`；图片 `mediaId`/`downloadCode`；文件 `fileName`/`mediaId`）、`createTime`（毫秒或字符串时间）、`recalled`/`isRecalled`（可能有）。
- 群：`openConversationId`、`title`/`name`、`memberCount`、`isExternal`/`external`/`groupType`（可能没有）。
- 成员：`openDingTalkId`、`nick`/`name`/`groupNick`、`corpId`/`orgId`（可能有）、`isExternal`（可能有）。
- 发送：`openTaskId`；发送状态：`sendStatus`（SUCCESS/PROCESSING/FAILED 等，大小写不定）、`openMessageId`、`openConversationId`、失败原因 `reason`/`errorMsg`。
- 出错：退出码非 0；stdout 或 stderr 里可能有 JSON `{"error": {...}}`、`friendly_hint`、`action_url`；未登录/登录过期时错误里有 `auth`/`login`/`token` 字样或退出码 2。

渠道无关的东西（会话、分流 `routing`、群负责人、AI 建议、知识回流）已经按 `(channel, group_id)` 设计，钉钉 `group_id` 用 `openConversationId`。`Channel.DINGTALK` 已经存在。

## 1. 配置（`app/config.py`）

| 变量 | 默认 | 说明 |
|---|---|---|
| `DINGTALK_ENABLED` | `false` | 总开关。false 时什么都不启动，发送按钮不出现，接口返回未启用 |
| `DINGTALK_DWS_BIN` | `dws` | dws 可执行文件 |
| `DINGTALK_HOME` | `/data/dingtalk` | 跑 dws 时的 `HOME`（登录态存这里，部署时挂卷）。子进程环境：继承当前环境，覆盖 `HOME`，加 `DWS_DISABLE_KEYCHAIN=1`、`NO_COLOR=1` |
| `DINGTALK_PROFILE` | 空 | 非空时每条 dws 命令都加 `--profile <值>`（多账号时用） |
| `DINGTALK_LISTEN` | `true` | 是否起事件常驻进程（测试里 false） |
| `DINGTALK_POLL_SECONDS` | `60` | 补漏：每隔多久对「最近 2 小时有消息或进群不到 1 小时」的群拉一次历史 |
| `DINGTALK_RECONCILE_MINUTES` | `10` | 每隔多久重拉群列表，并对所有在群里的群回看 24 小时（补漏和撤回） |
| `DINGTALK_BACKFILL_HOURS` | `72` | 新发现的群补拉多少小时的历史（旧消息不生成建议，`ingest._is_recent` 已管） |
| `DINGTALK_SEND_ALLOW_CHATS` | 空 | 逗号分隔 cid。**非空时只允许往这些群发**，其他群拒绝「钉钉发送目前只开放测试群，请复制后手动发送」 |
| `DINGTALK_RECEIVE_CHATS` | 空 | 逗号分隔 cid。非空时只收这些群（测试期用，别的群的消息直接丢掉、不建群记录以外的东西） |
| `DINGTALK_CMD_TIMEOUT` | `30` | 普通命令超时秒数（发文件、下载 120） |

## 2. 模块 `app/channels/dingtalk/`（把现在的 `app/channels/dingtalk.py` 桩换成包）

### 2.1 `dws.py`：命令执行
- `class DwsError(Exception)`：`code`（退出码）、`message`（中文，给人看）、`auth`（是否登录问题）、`hint`/`action_url`（有就带）。
- `class Dws`：构造参数 `runner=None`（测试注入；默认用 `subprocess.run`）。`run(args, timeout=None, json_out=True)`：拼 `[bin, *(["--profile", p] if p else []), *args]`，环境见上；超时抛 `DwsError("钉钉命令超时")`；退出码非 0 时从 stdout/stderr 找错误说明（JSON 里的 `error.message`/`message`/`friendly_hint`，否则 stderr 最后 3 行），判断 `auth`；**日志里不打完整命令行参数中的正文，只打子命令名和群 id**。`json_out=True` 时解析 stdout 为 JSON（stdout 前面可能混着非 JSON 行：从第一个 `{` 或 `[` 开始解析）。
- 方法（每个都只是拼参数 + 宽松解析，返回规范化后的 dict/list）：
  - `auth_status()` → `{logged_in, user_name, user_id, open_dingtalk_id, corp_name, corp_id, expires_at}`（取不到的为 None；`dws auth status --format json`）
  - `my_groups()` → `[{cid, name, member_count, external}]`
  - `members(cid)` → `{open_dingtalk_id: {"name":…, "corp_id":…, "external":…}}`
  - `list_messages(cid, since: datetime, limit=100)` → 迭代器，按时间正序 yield 规范化前的原始 dict，自动翻页（最多 20 页，防死循环：边界时间不前进就停）
  - `send_text(cid, text, at_ids, key)` → open_task_id
  - `send_file(cid, path, key)` → open_task_id
  - `send_status(open_task_id)` → `{status: "sent"|"pending"|"failed", message_id, error}`
  - `recall(cid, message_id)`
  - `download(cid, message_id, media_id, out_path)`
  - `grant_cross_org()`（失败只记 warning）
- 时间参数统一转成北京时间 `yyyy-MM-dd HH:mm:ss`。

### 2.2 `events.py`：消息 → `MessageIn`（纯函数，好测）
- `normalize(obj, source)`：把事件或历史消息统一成 `{message_id, cid, sender_id, sender_name, msg_type, content, create_time, media, recalled, title}`。
- `content_of(n)` → `(MessageType, 文字)`：text/markdown/richText 取文字（richText 拼接各段文字，图片段记 `[图片]`）；picture/image → IMAGE `[图片]`；file → FILE `[文件] 文件名`；video → VIDEO `[视频]`；audio/voice → OTHER `[语音]`；link → TEXT `标题 链接`；interactiveCard/card → OTHER `[卡片] 标题`；其他 OTHER `[其他消息]`。content 是 JSON 字符串时先解析。引用回复：正文不变，`quoted_message` 留在 raw。
- `to_message_in(n, chat_name, external, members)`：`channel=DINGTALK, external_id=message_id, group_id=cid, group_name, is_external_group, sender_id, sender_name`（成员名单里的群昵称优先，其次消息里的名字）`, msg_type, content, sent_at`（毫秒或字符串都要能转）`, raw`（原始 dict，去掉任何 token 类字段）。

### 2.3 `directory.py`
- 群名/是否外部群：`dingtalk_chats` 表 + `my_groups()`；成员：`members(cid)` 内存缓存 10 分钟，遇到没见过的发送人强制刷新一次（每群每分钟最多一次）。和飞书 `directory.py` 一样的写法。

### 2.4 新表 `dingtalk_chats`（`app/models.py`；`db.py` 里如需补列照现有写法）
`cid` 主键、`name`、`external`（bool）、`member_count`、`in_group`（账号是否还在群里）、`joined_at`（第一次发现）、`left_at`、`last_synced_at`、`last_error`。另外用 `SyncCursor` 记 `dingtalk_self`（本账号 open_dingtalk_id、名字、corp_id，登录后写入）。

### 2.5 `listener.py`：事件常驻进程
- `start()`/`stop()`：`DINGTALK_ENABLED` 且 `DINGTALK_LISTEN` 且已登录时，在守护线程里 `Popen` 事件命令，逐行读 stdout（每行一个 JSON），交给 `ThreadPoolExecutor(max_workers=2)` 入库（每个任务自己开 `db.SessionLocal()`），读线程本身不碰数据库；另一个线程读 stderr：看到 `[event] ready` 记 connected=True，其他行留最近 20 行用于排错（不记正文）。
- 进程退出：connected=False，按 5s、15s、60s、之后每 5 分钟退避重启；登录失效（stderr 有登录/认证错误）时不再重启，状态写「钉钉账号登录已失效，请在团队设置 · 钉钉群里重新登录」，等重新登录后 `start()`。
- `stop()` 发 SIGTERM（**不要 kill -9**，否则服务端订阅不会退订），等 10 秒。
- `status()` → `{enabled, logged_in, connected, account_name, corp_name, detail, last_event_at, since, mode}`；`ready` = 已启用 + 已登录 + （listen 模式下 connected，或 poll 模式下最近一次拉取成功）。

### 2.6 `sync.py`
- `receive(session, raw, source)`：`receive_allowed(cid)` 检查 → normalize → 群没登记就 `_ensure_chat`（查 my_groups 缓存拿名字）→ `ingest.ingest()`；新入库且是图片/文件/视频时 `media.submit()`；历史消息里标了已撤回的，已入库的标 `recalled_at`（并按 2.8 更新我们发的任务的撤回状态），没入库的不收。
- `discover(session)`：`my_groups()` → 新群登记（`in_group=True, joined_at=now`）并补拉 `DINGTALK_BACKFILL_HOURS`；列表里没有了的标 `in_group=False, left_at`；改名的更新名字。
- `sync_chat(session, cid, since=None)`：拉历史逐条 `receive`，返回新入库条数；成功写 `last_synced_at`、清 `last_error`。
- `poll()`：每 `DINGTALK_POLL_SECONDS` 一轮，只拉活跃群（2.1 里的条件），起点 = 该群最后一条消息时间 − 2 分钟；`reconcile()` 每 `DINGTALK_RECONCILE_MINUTES` 一轮：discover + 所有在群里的群从 max(最后一条 − 2 分钟, now − 24 小时) 拉。单个群出错写 `last_error`，不影响其他群。全部群都失败且是登录问题时把 listener 状态标成登录失效。
- `app/main.py` 照 `_poll_feishu` 加 `_poll_dingtalk()` 后台循环（`asyncio.to_thread`）；启动时 `DINGTALK_ENABLED` 才加；启动后先跑一次 reconcile。
- 首次登录后自动 `grant_cross_org()` 一次（失败只记日志）。

### 2.7 `media.py`
照 `app/channels/feishu/media.py`：`wants_media(msg)`、`submit(message_id)`、`fetch(message_id)`：从 raw 里取 mediaId/downloadCode 和文件名，下载到临时目录再 `attachments.save(..., source="channel")`；超大小写 `media_error`。`app/api/conversations.py` 的 `fetch_media` 要支持钉钉。

### 2.8 适配器 `DingTalkAdapter`（`app/channels/dingtalk/__init__.py`）
- `is_internal(raw, sender_id)`（纯函数，供 mentions/colleagues 用）：`raw.source == "workbench"`；发送人是本账号（`SyncCursor dingtalk_self`）；在同事名单上（`colleagues.is_colleague(Channel.DINGTALK, sender_id)`）；成员信息里 `corp_id` 等于本账号 corp_id → 我方。其他 → 客户。
- `parse()` 抛 `NotImplementedError("钉钉消息由 dws 事件进程接收")`；`sender_kind()` 我方 `internal`、客户 `external`；`needs_reply` 用基类默认。

### 2.9 发送（新文件 `app/channels/dingtalk/sending.py`，`send_queue` 里只加分发）
- `send_queue.SUPPORTED_CHANNELS` 加 DINGTALK；`enqueue()` 开头遇到 DINGTALK 转给 `sending.enqueue()`（同飞书的写法，不走发送号/发送电脑）。
- 检查（都是 `SendRejected`，文案带「请复制后手动发送」）：未启用/未登录 →「钉钉账号没登录」；allowlist；`in_group` 为 false →「工作台的钉钉账号不在这个群里」；内容为空；`_check_group_rate` 照旧。
- 建 `SendTask(channel=DINGTALK, assigned_agent=agent_id="dingtalk-account", group_name=群名)`。
- **把三处 `if channel == FEISHU: send_queue.kick_feishu(id)` 改成一个 `send_queue.kick(task)`**，里面按渠道分发到飞书或钉钉（`api/sending.py` 两处、`api/conversations.py`、`api/suggestions.py`），撤回同理 `kick_recall(task)`；`main.py` 启动时 `resume_dingtalk()` 接着发排队中的钉钉任务。
- 后台发送（线程池，照 `_send_feishu`）：领取 QUEUED→SENDING；先发文字：mentions 里有 open_dingtalk_id 的把正文中第一个「@名字」换成 `<@id>` 并加进 `--at-open-dingtalk-ids`，找不到的按普通文字发、写进 `warning`；换行转 Markdown 硬换行；再依次发附件（附件文件先拷到临时目录、用原文件名）。幂等键 `f"{task.id}-{段号}"`。每段发出后轮询 `send_status`（每 1 秒、最多 15 秒）拿 message_id；超时没拿到就把 open_task_id 记进 `external_ids`（前缀 `task:`），状态仍算发出但 `warning` 写「发送结果待确认」。
- 每段拿到 message_id 就插一条 `Message`（`sender_id`=本账号 open_dingtalk_id、`sender_name`=本账号名字、`raw={"source":"workbench","send_task_id":…}`），和飞书一样处理唯一约束冲突。全部成功 SENT；中途失败 FAILED + 中文 error（「文字已发出，第 2 个附件没发出：…」）。`_sync()` 同步到建议。
- `landed()`：钉钉任务按 `external_ids` 查 Message（同飞书分支，可直接把飞书那支改成 `in (FEISHU, DINGTALK)`）。
- `expire_stale`：SENDING 超时文案「钉钉发送结果未知，请先到钉钉群里确认是否发出，避免重复」；QUEUED 超时文案「钉钉账号可能没登录」。
- 撤回：`request_recall()` 对钉钉同飞书（时限 `finished_at + RECALL_WINDOW`，不看发送电脑）；后台逐条 `recall()`，成功的 Message 设 `recalled_at`；全部成功 recalled、部分 partial、都失败 failed；文字撤回了调 `_after_recall()`。`recall_deadline()` 用 finished_at。
- `SendTaskOut.agent_label` 对钉钉任务返回「钉钉账号（名字）」。

### 2.10 @ 群成员、同事名单
- `mentions._directory_members()` 支持钉钉（`{id: name}`）；`_kind()` 用 2.8 判断。
- `colleagues.candidates()` 钉钉分支：用 2.8 判断「是客户」的才列为候选。

### 2.11 登录（`app/channels/dingtalk/login.py`）
- `start_login()`：已有进行中的就返回它；否则后台 `Popen([bin, "auth", "login", "--device"])`（不加 `--format`），读它的 stdout/stderr，用正则找第一个 `https://` 网址和看起来像设备码的串（大写字母数字和横杠，6–12 位，出现在「code」「码」附近）；状态 `{state: "waiting"|"done"|"failed"|"expired", url, code, started_at, error}`。进程退出 0 → done：调 `auth_status()` 写 `SyncCursor dingtalk_self`、`grant_cross_org()`、`listener.start()`、触发一次 reconcile；非 0 → failed（错误取最后 3 行）；10 分钟没完成 → 结束进程、expired。
- `logout()`：先 `listener.stop()`，再 `dws auth logout`。

### 2.12 接口（新 `app/api/dingtalk.py`，登录即可看，写操作要管理员）
- `GET /api/dingtalk/status` → 2.5 的 status + `allow_chats` + `receive_chats` + 登录进行中的状态。
- `GET /api/dingtalk/chats` → `dingtalk_chats` 列表 + 每群消息数、最后消息时间、负责人（`routing.owner_of`）、`receiving`（是否在收的白名单内），按最后消息时间倒序。
- `POST /api/dingtalk/chats/{cid}/sync`（管理员）→ `{created: n}`。
- `POST /api/dingtalk/login`（管理员）→ 登录状态；`GET /api/dingtalk/login` → 登录状态；`POST /api/dingtalk/logout`（管理员）。
- `GET /api/send/status` 的 `SendStatusOut` 加 `dingtalk: DingTalkStatusOut | None`（未启用为 null）：`{enabled, ready, logged_in, connected, account_name, corp_name, detail, last_event_at, allow_chats, mode}`。企业微信、飞书原有字段不变。

## 3. 验收标准（Claude 会逐条核）

1. `cd backend && .venv/bin/python -m pytest -q` 全部通过（现有测试不能坏），新增 `tests/test_dingtalk.py`（可以拆多个）。
2. 测试全部离线，用假 runner（按参数返回预设 stdout/退出码，并记录调用参数）：
   - 事件和历史两种格式、驼峰/下划线两种键名都能解析；text/markdown/richText/picture/file/video/audio/link/card/未知类型；content 是 JSON 字符串时也行。
   - 客户消息入库后开会话、排进 AI 建议（照 `test_feishu.py` 用 FakeLLM）；本账号、同事名单、同 corp 的人发的不生成建议。
   - 事件和历史拉到同一条只入库一次；RECEIVE 白名单外的群不入库。
   - discover：新群登记并补历史、退群标 in_group=False、改名更新。
   - 历史里标已撤回 → 消息 recalled_at。
   - 发送：文字（含一个能 @ 的人和一个找不到的人）+ 1 张图 + 1 个文件，按顺序调 send/send_status，参数里有 `--ai-tag=false`、`--idempotency-key`、`--at-open-dingtalk-ids`、正文 `<@id>`、换行转成硬换行；external_ids 三个、插了三条 Message、任务 SENT、warning 写了没 @ 上的人、建议同步；第二段失败时 FAILED 且 error 说明哪段没发出；allowlist 外被拒；不在群里被拒；未启用被拒且企业微信、飞书发送不受影响；send_status 一直 pending 时任务仍 SENT 并写「发送结果待确认」。
   - landed() 对钉钉任务返回 complete。
   - 撤回：全部成功 → recalled + 消息 recalled_at + 客户消息回到待回复；部分失败 → partial。
   - DwsError：退出码非 0、stdout 有 JSON 错误、登录失效三种都转成中文且 `auth` 判断正确；命令超时。
   - listener：假进程输出 ready + 两行事件 + 退出 → 两条入库、connected 先 True 后 False、触发退避重启；登录失效时不重启。
   - 登录：假进程输出含网址和码 → status 有 url、code；退出 0 → done 并写 self；退出 1 → failed。
   - `/api/send/status` 带 dingtalk 字段（未启用为 null）；`/api/dingtalk/chats`、`/sync`、`/login` 权限正确（技术支持调写接口 403）。
3. 不开 `DINGTALK_ENABLED` 时，后端启动、企业微信和飞书收发、所有现有接口行为完全不变；不会去找 dws 可执行文件。
4. 代码风格跟现有一致：中文注释写「为什么」，函数短小，不引入新依赖。

## 4. 交回

做完在工作树根目录写 `CODEX_DONE.md`：改了哪些文件、每条验收标准怎么验的、测试数量、拿不准的地方（尤其是对 dws 输出结构做的假设，逐条列出，方便拿到真实样本后对照）。不要提交 git。
