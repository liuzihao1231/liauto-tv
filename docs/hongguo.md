# 在 Liauto TV 安装红果短剧

红果入口由两个容器配合提供。你在 `player` 里登录、选剧和观看，`shortdrama` 运行第三方程序 [短剧猫 ShortDramaCat](https://github.com/kiroswu/hongguo-shortdramabox)，负责获取在线剧目。**短剧无需提前下载、导入 Emby 或刮削。当前版本仍需要一个可用的 Emby 服务和账号才能登录。** 即使 Emby 片库为空，也可以单独浏览红果。默认配置要求 Emby 账号具备远程访问权限。

| 你现在的情况 | 从哪里开始 |
| --- | --- |
| 第一次装 Liauto TV | [第 1 步](#1-准备项目) |
| 已装播放器，左侧没有红果 | [第 2 步](#2-启用红果)，保留原有配置 |
| 已有兼容的短剧猫服务 | [连接已有服务](#连接已有服务) |
| 想让 AI 帮忙安装 | [复制这段话](#发给-ai-的安装请求) |

## 1. 准备项目

在运行 Docker 的 NAS 或 Linux 主机上打开终端。首次构建还需要访问 GitHub、npm、PyPI 和基础镜像源。仓库内置的安装方案面向 **x86_64 / amd64**，需要 Docker Compose v2、Git、curl 和 sha256sum 或 shasum。ARM NAS 可以连接另一台机器上运行的兼容服务。

```sh
uname -m
docker compose version
git clone https://github.com/liuzihao1231/liauto-tv.git
cd liauto-tv
test -f .env || cp .env.example .env
```

下文所有命令都在含有 `docker-compose.yml` 的项目根目录执行。已有部署请进入原目录，沿用原来的 Compose 项目名、环境文件及附加配置，避免创建空白的历史卷。

## 2. 启用红果

编辑项目根目录的 **`.env`**。已有配置请修改对应行或去掉行首的 `#`，避免重复定义。先确认 `EMBY_URL` 指向容器能访问的 Emby 地址，再启用下面两项。

```dotenv
COMPOSE_PROFILES=drama
DRAMA_URL=http://shortdrama:9587
```

- `COMPOSE_PROFILES=drama` 让 Compose 启动短剧猫。已有其他配置组时用逗号追加 `drama`。
- `DRAMA_URL` 让播放器显示红果入口，并从 Docker 内部网络访问短剧猫。保留服务名 `shortdrama`，无需映射或反代 9587 端口。

例如，Emby 和播放器都运行在局域网地址为 `192.168.1.20` 的 NAS 上，首次安装可以使用以下完整示例。把两处示例 IP 改成实际地址。已经配好反代的用户请保留原来的监听设置。

```dotenv
EMBY_URL=http://192.168.1.20:8096
PLAYER_BIND=192.168.1.20
PLAYER_PORT=8088
COMPOSE_PROFILES=drama
DRAMA_URL=http://shortdrama:9587
```

默认的 `PLAYER_BIND=127.0.0.1` 只允许本机访问。不要在 `.env` 中填写 Emby 密码。

## 3. 下载并启动

请先阅读[上游使用说明和非商业用途限制](https://github.com/kiroswu/hongguo-shortdramabox#readme)。仓库只提供构建文件和下载脚本。脚本下载 [v0.9.11 的 Linux x86_64 程序](https://github.com/kiroswu/hongguo-shortdramabox/releases/tag/v0.9.11) 并验证 SHA-256。已有相同版本且校验通过的文件可跳过下载。

```sh
sh hongguo-cat/download.sh
```

下载成功后，根据当前登录方式选择一组命令。首次安装选择默认方式即可。

**默认登录或家庭密码登录**

```sh
docker compose config --services &&
docker compose up -d --build &&
docker compose ps
```

**已启用手机密钥登录的站点**

```sh
docker compose -f docker-compose.yml -f compose.phone.yml config --services &&
docker compose -f docker-compose.yml -f compose.phone.yml up -d --build &&
docker compose -f docker-compose.yml -f compose.phone.yml ps
```

确认输出包含 `player` 和 `shortdrama`，两个容器都应为运行状态。修改环境变量后要执行 `up -d` 更新容器，单独 `restart` 不会加载新配置。

## 4. 检查并试播

等播放器启动后运行以下命令。它从 `player` 内检查入口和短剧猫的首页列表，不需要提供密码。

```sh
sh hongguo-cat/check.sh
```

手机密钥模式改用 `sh hongguo-cat/check.sh -f docker-compose.yml -f compose.phone.yml`。

看到「红果短剧入口已启用，首页返回 … 条记录」后，在浏览器打开播放器。按示例配置，局域网地址为 `http://192.168.1.20:8088`。用原来的方式登录，进入家庭成员档案，点左侧「红果短剧」，打开一部剧，选择未锁定的集数，等到已加载后点击画面。首次转码需要等待。车机播放请使用 [HTTPS 反向代理](../README.md#用车机访问)。

检查脚本只验证入口和列表。实际播放还依赖上游访问权限、网络及 FFmpeg 转码。

## 连接已有服务

如果已经运行兼容的短剧猫，跳过下载和本仓库的 `shortdrama` 容器。将 `.env` 中的 `DRAMA_URL` 设为 **从 player 容器可访问** 的地址，例如 `http://192.168.1.30:9587`。从 `COMPOSE_PROFILES` 中移除 `drama`，保留其他配置组。使用原部署的 Compose 参数执行 `docker compose up -d --build player`，再做第 4 步检查。此时仅有 `player` 运行也正常。

## 常见问题

| 现象 | 先检查什么 |
| --- | --- |
| 提示必须填写 EMBY_URL | 先配置实际 Emby 服务地址。容器中的 127.0.0.1 指向该容器自身。 |
| 构建提示找不到 ShortDramaCat | 在项目根目录运行下载脚本，确认文件为 `hongguo-cat/ShortDramaCat`，大小写一致。若校验失败，请重新下载官方固定版本，保留校验。 |
| 提示 exec format error | 检查 CPU 架构是否为 x86_64。在 ARM 主机上可改用已有兼容服务。 |
| 只有 player，未启动内置短剧猫 | 检查 `.env` 中的 `COMPOSE_PROFILES=drama`，用 `docker compose config --services` 核对。 |
| 没有红果入口 | 检查 `DRAMA_URL` 是否取消注释，按第 3 步重建容器，然后刷新播放器。 |
| 有入口，但列表为空或报 502 | 先跑检查脚本，再看 `docker compose logs --tail=50 shortdrama`。检查短剧猫网络和上游服务状态。 |
| 有列表但播不了 | 换一集未锁定的内容，检查 `docker compose logs --tail=50 player`。如经反代访问，检查转码等待时间。 |

## 发给 AI 的安装请求

> 请先阅读 https://github.com/liuzihao1231/liauto-tv/blob/main/docs/hongguo.md ，帮我在 NAS 上给 Liauto TV 安装红果短剧（短剧猫 ShortDramaCat）。先检查 CPU 架构、Docker Compose、现有部署目录、登录方式及 Emby 地址。已有部署请保留原配置、卷和手机绑定。按教程下载校验并启用短剧服务，保持 9587 仅内部访问。最后运行检查脚本，告诉我播放器访问地址、检查结果和如何试播。不要输出任何密码、令牌或完整的 .env。
