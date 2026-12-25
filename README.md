# liauto-tv

**面向车机浏览器的自托管播放器，全程不创建 `<video>` 元素。**

用已有的 Emby 账号登录，在一个页面里浏览 Emby 片库、本地视频和可选的红果短剧。

这是独立的社区项目，与理想汽车及相关媒体平台没有隶属或合作关系。**请在安全停车后使用**，仅播放你有权访问的内容。

![Emby 的 HLS 播放界面，顶部可选择字幕和播放方式](docs/screenshots/emby.jpg)

## 不用 `<video>`，画面和声音怎么播放？

[CanvasPlayer](src/CanvasPlayer.js) 通过 libmedia 读取媒体流，使用 WebCodecs 或 WASM 解码。画面逐帧绘制到 **Canvas**，声音通过 **Web Audio** 输出。支持 AudioWorklet 时，播放器根据已送入音频输出的样本校准画面。

这个约束也适用于后台和兼容路径。播放器不创建隐藏或临时的 `<video>`，也不从原生视频元素复制画面。若媒体只能通过 libmedia 的 MSE 模式播放，播放器会提示不兼容。Emby 用户可以尝试切换到“流畅转码”。

### Chrome 开发者工具实测

这次测试从页面启动一直记录到第二集播放完毕，覆盖暂停、续播、跳转、切换片源和自动连播。**全程没有检测到 `<video>` 元素的创建或插入。**

![Chrome DevTools 控制台显示各阶段的 Canvas 数量，以及始终为零的 video 创建、插入和 DOM 计数](docs/screenshots/devtools.png)

截图沿用[浏览器回归测试](test/browser/canvas.js)的监听代码，在页面脚本运行前开始计数。控制台中的 `playbackChecks` 是为截图记录的 8 次采样。

- `videoCreated` 和 `videoInserted` 分别记录通过 `createElement` 或 `createElementNS` 创建的 `<video>` 数量和插入 DOM 的次数。元素被移除后，累计值仍会保留。
- `videoInDOM` 是每次采样时页面中的 `<video>` 数量。最后一条控制台命令直接查询了这个值。

[在本机运行同样的检查](#验证全程无-video)，还可以验证 Canvas 是否持续绘制不同的画面。

## 播放体验

- **Emby** 支持分层浏览、搜索、继续观看、原画直放和 HLS 转码。可选字幕，默认优先简体中文。选中字幕后由 Emby 转码烧录，切回原画会关闭字幕。
- **继续观看** 同时显示 Emby 影片和红果短剧。短剧卡片会显示上次看到的集数和时间。点开卡片，再点画面即可从该处续播。
- **短剧** 支持搜索、选集、自动连播和 1×、1.5×、2× 倍速。播放时 NAS 提前准备下一集。遇到锁定集或最后一集就停止。
- **本地视频** 支持预先转好的 HLS 和 MP4。每个影片目录使用 `index.m3u8` 或 `index.mp4` 作为入口。

| 短剧 · 2× 播放，下一集已缓存 | 本地 MP4 · 拖动进度条可跳转 |
| --- | --- |
| ![短剧播放界面，显示下一集已缓存、2 倍速和上下集按钮](docs/screenshots/drama.jpg) | ![本地 MP4 播放界面，底部显示时间和进度条](docs/screenshots/local.jpg) |

截图来自桌面版 Chrome，使用模拟片库和本地测试片。测试片由 [湖畔](https://images.unsplash.com/photo-1470770841072-f978cf4d019e)、[夜景](https://images.unsplash.com/photo-1519608487953-e999c86e7455)和[山峰](https://images.unsplash.com/photo-1469474968028-56623f02e42e)照片制作，照片适用 [Unsplash 许可](https://unsplash.com/license)。

### 家庭成员

用一个 Emby 账号登录，打开站点时选择自己的头像。首次点“添加成员”设置昵称和头像，之后可在“编辑成员”里继续添加，最多 8 人。进入片库后点当前头像即可切换。改名或换头像不影响已有进度。

| 记录 | 主档案 | 其他家庭成员 |
| --- | --- | --- |
| Emby 影片和剧集 | 沿用账号原有记录，与 Emby 官方客户端同步 | 各自保存在 NAS，最多保留最近 1000 条，不写入共享账号 |
| 红果短剧 | 保留原有短剧进度 | 每人单独保存，从空记录开始 |

其他设备打开同一站点，登录同一账号并选择自己的头像，即可接着看。家庭成员共用该账号的片库权限，头像没有单独的密码。请仅与可信赖的家人共享账号。

### 竖屏短剧和选集

两侧留白足够时，点“靠左”或“靠右”可移动竖屏画面，点“居中”复位。连播和手动切集沿用当前位置，返回片库后复位。播放页上方的“选集”会直接定位当前集，从“继续观看”进入也可使用。

## 用 Docker Compose 启动

需要 Docker Compose v2 和一个可从容器访问的 Emby 服务。首次构建需要访问 npm、GitHub 和基础镜像源。

```sh
git clone https://github.com/liuzihao1231/liauto-tv.git
cd liauto-tv
cp .env.example .env
```

编辑 `.env`，至少填写 `EMBY_URL`，例如 `http://emby.lan:8096`。如果 Emby 在宿主机上，请填写容器能访问的地址。账号密码在登录页输入，不要写进配置文件。

```sh
docker compose up -d --build
docker compose ps
```

在部署机器上打开 [http://127.0.0.1:8088](http://127.0.0.1:8088)，登录并选择头像，再选择影片，等到提示已加载再点击画面。再次点击可暂停或继续。

### 用车机访问

默认端口只监听本机。如果反向代理在另一台设备上，将 `PLAYER_BIND` 改为 NAS 的局域网地址并重新执行 `docker compose up -d`。让代理通过 HTTPS 转发到播放器，保留 Host、Range 和 X-Forwarded-Proto，关闭代理缓存。首次转码可能耗时较长，建议将代理读取超时设为 300 秒。

车机端优先使用 HTTPS，以便使用 AudioWorklet。请限制后端端口的访问范围，不要把短剧服务单独暴露到公网。

在自己的车机上登录时可勾选“记住这台设备”。从本次登录起 90 天内，重新打开站点只需选择头像。浏览器需保留本站 Cookie。清除站点数据、Emby 撤销授权或主动退出账号后，需要重新登录。切换家庭头像不会退出账号。

浏览器通过 HttpOnly Cookie 保存随机凭据。播放器只将加密后的 Emby 授权信息保存到 `drama_history` 卷内的 `sessions` 目录，不保存密码。恢复登录时会重新向 Emby 验证账号和权限。未勾选时使用临时会话，重启播放器后失效。

### 微信扫码登录（可选）

先将播放器部署到车机与手机都能打开的 HTTPS 域名。扫码默认关闭，管理员可在部署目录用 Bash 执行以下命令。设置一个独立的家庭密码（12 至 256 位），不要复用 Emby 或管理后台密码。

```bash
read -r -s -p '设置家庭密码 ' household_password
printf '\n'
printf '%s' "$household_password" | docker compose exec -T player node server/household.js && docker compose restart player
unset household_password
```

1. 在车机上打开登录页，使用微信扫一扫，确认手机与车机显示相同的四位数字。只扫描自己面前的车机，不要扫转发的截图。二维码在本地生成，三分钟内有效，只能用一次。
2. 在手机上输入家庭密码。第一次还需关联已有的 Emby 账号，建议使用仅有必要片库权限的账号。后续扫码只填家庭密码，车机自动进入头像选择。微信仅用于打开网页，无需微信账号授权。
3. 每台车机可独立退出。清除 Cookie 后可重新扫码，浏览器需在当前会话允许 Cookie。手机不会获得车机的登录凭据。

家庭密码通过 scrypt 派生密钥，Emby 授权用 AES-256-GCM 加密保存在私有卷的 `sessions/household.json`。所有知道家庭密码的人都能使用关联账号在播放器内的权限。若授权被撤销，需重新关联原账号。重新执行设置命令会清除关联，已登录的设备仍可能有效。如需立即取消所有扫码设备的访问，请同时在 Emby 撤销对应授权。配对请求保存在内存中，反向代理需将同一轮请求转给同一个播放器进程。

### 手机密钥和家庭账户（可选）

启用后，车机只显示二维码。后台为每个观看账户生成专属绑定码，微信扫描后在当前浏览器的 IndexedDB 内保存不可导出的签名私钥。服务器保存公钥和账户关联。微信只负责打开网页，无需获取微信号或 OpenID。换手机、换浏览器或清除微信内的网站数据后需重新绑定。

1. 先按上一节关联一次家庭片库，确认能看到原有家庭档案。准备与车机和手机都能连通的 HTTPS 播放器地址。
2. 在 `.env` 增加 `PLAYER_PUBLIC_URL`（播放器 HTTPS 地址，含非标准端口）和 `PHONE_ADMIN_IP`（NAS 的局域网 IPv4 地址）。管理端口固定为 8089，只允许同一 /24 网段的电脑直接访问。管理页面使用 HTTP，仅适用于可信的家庭局域网。不要转发管理端口或向其他人分享管理员链接。
3. 在部署目录用 Bash 执行以下命令。请确保容器内的 node 用户能写入私有目录（官方 Node 镜像通常使用 UID 1000）。初始化会用原家庭密码解锁现有 Emby 授权，再用独立随机密钥加密。请保管 `phone-private` 和历史卷，不要将它们放进媒体目录。

```bash
docker compose build player
mkdir -m 700 phone-private
read -r -s -p '原家庭密码 ' family_secret
printf '\n'
printf '%s' "$family_secret" | docker compose run --rm --no-deps -T \
  -v "$PWD/phone-private:/private" player node server/phones.js /private/phone.json
unset family_secret
docker compose -f docker-compose.yml -f compose.phone.yml up -d player
```

4. 在自己的可信终端执行以下命令获取管理员专用链接。第一次在电脑上打开它，浏览器会保存管理密钥。今后重建服务时仍需同时指定两个 Compose 文件。

```bash
docker compose exec -T player node -e 'console.log("http://"+process.env.PHONE_ADMIN_ADDRESS+"/#admin="+require("/run/secrets/phone.json").admin)'
```

5. 给已有账户点“绑定手机”，或输入昵称点“创建并生成绑定码”。可保存图片单独发给本人。绑定码仅能用一次，3 分钟内有效。一个手机浏览器只绑定一个账户。已绑定的手机也可以在登录成功后邀请新成员，但无法指定其他人的已有账户。
6. 用绑定手机扫描任意设备的登录码，页面打开后自动登录该手机对应的账户，不会再要求点确认或选择头像。扫码登录仅使用当前浏览器会话。请只扫面前设备的登录码，打开别人转发的登录链接或二维码也可能授权对方的设备。手机结果页可点“退出这次登录”，其他设备不受影响。点“换人”退出当前会话并显示新二维码。后台撤销某台手机后，由它授权的登录在下次请求时失效，观看记录保留。

密钥模式会拒绝原来的账号密码和家庭密码登录，也会使原先未关联手机的会话失效。若 Emby 撤销了共享授权，需要管理员在可信网络内用原模式重新关联，备份并移走旧的 `phone-private/phone.json` 后再初始化，旧的管理快捷方式随之失效。

### B 站与家庭账户

手机密钥模式下，已登录的家庭账户可以进入「B 站」。先用微信登录自己的家庭账户，再点「绑定 B 站账号」，用哔哩哔哩 App 扫码并在 App 内确认。两次扫码用途不同。绑定后可在其他设备用同一家庭账户访问个人推荐和 B 站历史。请只在可信屏幕上绑定和查看个人内容，用完点「换人」退出。

- 未绑定也能看热门、搜索关键词，或粘贴 BV 号和包含 BV 号的网址。绑定后可以点「解绑」移除本站保存的授权。若授权失效，请先解绑再扫码。
- 「B 站历史」读取平台的观看记录。「本站续播」使用 NAS 的独立记录，不向 B 站提交播放进度。按家庭账户和 B 站账号分开保存，访客进度也单独存放，每组最多保留 100 条。
- 播放器使用 B 站返回的可用 MP4 清晰度，支持分 P、倍速、拖动和全屏。视频仍走 Canvas 和 Web Audio，没有原生视频元素、外部网页嵌入或第三方解析线路。部分内容只有其他格式或另有访问限制，这种情况下会提示不可播放。
- NAS 用独立派生密钥对授权加密后写入历史卷的 `bili` 目录。播放 URL 只在服务端短时保存。请妥善保护私有配置和历史卷。接入使用 B 站网页接口，接口变动、账号限制和网络环境都可能影响可用性。

### 部署参数

| 配置项 | 用途 | 默认值 |
| --- | --- | --- |
| `EMBY_URL` | Emby 服务地址，Compose 启动时必填 | 空 |
| `PLAYER_BIND` | 宿主机监听地址 | `127.0.0.1` |
| `PLAYER_PORT` | 宿主机端口 | `8088` |
| `HLS_DIR` | 只读挂载的本地片库目录 | `./transcoded` |
| `LOCAL_USERS` | 额外允许浏览本地片库的 Emby 用户名，逗号分隔 | 仅管理员 |
| `DRAMA_URL` | 可选短剧服务的内部地址 | 关闭 |

Compose 默认要求 Emby 账号具备远程访问权限。原画直放建议使用 H.264/AAC MP4。无法解码或需要字幕时可选“流畅转码”，转换能力取决于 Emby 服务和账号权限。

## 可选功能

### 短剧

播放器通过单独部署的 [短剧猫](https://github.com/kiroswu/hongguo-shortdramabox) 获取列表和播放信息。仓库不包含第三方程序、片源或账号。使用前请阅读上游的使用说明和非商业用途限制。以下辅助脚本适用于 Linux x86_64 容器，需要 curl 及 sha256sum 或 shasum。

```sh
sh hongguo-cat/download.sh
```

脚本会下载并校验固定的 v0.9.11 发布文件。在 `.env` 中取消以下两行的注释，然后重新执行 `docker compose up -d --build`。

```dotenv
COMPOSE_PROFILES=drama
DRAMA_URL=http://shortdrama:9587
```

短剧进度按 Emby 账号和家庭成员分别保存。播放中每 5 秒保存一次，暂停、返回片库或页面切到后台时也会尝试保存。播完一集后，记录会移到下一集开头。没有可播放的下一集时，这部剧会从“继续观看”中移除。预缓存不会更新进度。

每位成员最多保留最近 24 部未看完的短剧。Docker Compose 将家庭档案和进度保存在独立的 `drama_history` 卷中，重建容器后仍然保留。原生运行默认写入 `~/.liauto-tv/history`，可用 `DRAMA_HISTORY_DIR` 指定私有目录。请勿将该目录放入静态文件、媒体或转码缓存目录。

如果你已运行兼容服务，只需设置 `DRAMA_URL`。短剧内容能否播放取决于上游可用性和访问权限。首次播放由 FFmpeg 在服务端转码，缓存位于容器内的 `/tmp/liauto-drama`。每次新增缓存时按 24 小时和 1 GiB 清理，重新创建容器会清空缓存。

### 本地片库

将影片放在 `HLS_DIR` 下，每部影片独立一个子目录。HLS 播放列表和它引用的分片应放在一起。macOS 用户可以安装 FFmpeg 后用仓库中的 VideoToolbox 脚本预转码。

```sh
bash scripts/transcode-to-hls.sh /path/to/movie.mkv ./transcoded 影片名
```

## 缓冲和音画同步

| 缓存位置 | 目标 | 作用 |
| --- | --- | --- |
| 浏览器压缩数据 | 短剧 60 秒，Emby 和本地视频 40 秒 | 减少网络波动造成的停顿 |
| 音频工作线程 | 最多约 4 秒，启动前约 1.5 秒，耗尽后重新积累约 2.5 秒 | 吸收短时解码延迟 |
| NAS | 当前短剧的下一集 | 提前完成转码，缩短切集等待 |

预读目标受网络、转码速度和文件格式影响。提前退出可能多用流量。倍速切换时，已经解码的声音会先按原速播放。支持 AudioWorklet 时，播放器按实际送到音频输出的样本校准画面，缓冲耗尽时一起等待。系统打断音频时可点击画面继续。旧浏览器保留兼容音频输出。

## 本地开发和测试

使用 Node.js 22.12 或更新版本。原生运行短剧转码需要安装 FFmpeg。

```sh
npm ci
npm run check
EMBY_URL=http://emby.lan:8096 npm run dev
```

开发页面默认在 [http://localhost:5173](http://localhost:5173)，API 在本机 8080 端口。原生开发时用环境变量传递配置。未配置 `EMBY_URL` 时仅提供本机免登录片库，请勿对外转发。

`npm run check` 依次运行测试、准备播放资源和构建前端。首次构建会从锁定的 npm 包复制播放器分块，从固定的 libmedia 提交下载并校验 WASM。后续构建可复用校验通过的本地文件。

### 验证全程无 `<video>`

安装桌面版 Google Chrome 及带 libx264 的 FFmpeg 后，在项目根目录运行以下命令。

```sh
npm run test:canvas
```

测试使用临时生成的音视频和模拟片库，无需 Emby 账号。它会在 Chrome 中播放 HLS 和本地 MP4，执行暂停、续播和拖动，再从“继续观看”恢复短剧，以 2 倍速接播下一集，并确认完结后移除记录。即使 `<video>` 只在后台创建后立即销毁，也会触发测试失败。

## 许可

本项目代码按 [GNU GPL 第 3 版](LICENSE) 发布，标识为 `GPL-3.0-only`。第三方组件、独立服务及媒体内容各自适用原有条款，详见 [第三方说明](THIRD_PARTY.md)。
