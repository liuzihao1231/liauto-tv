# 第三方说明

本仓库包含播放器的应用源码、配置、测试和构建脚本。运行时依赖和可选服务由部署者自行获取。

| 组件 | 用途及来源 |
| --- | --- |
| [libmedia v1.3.0](https://github.com/zhaohappy/libmedia/tree/18a7333e3e0da8e47945b85a08cb10e58b9f8b0a) | 播放器与解码资源。Copyright © 2024–present Gaoxing Zhao。[LGPL-3.0-or-later](https://github.com/zhaohappy/libmedia/blob/v1.3.0/COPYING.LGPLv3)。WASM 的文件清单及校验值见 [libmedia.sha256](scripts/libmedia.sha256)。 |
| [React](https://github.com/facebook/react)、[Vite](https://github.com/vitejs/vite)、[Fastify](https://github.com/fastify/fastify) | 界面、构建和 HTTP 服务。各 npm 包版本、来源和许可信息见 [package-lock.json](package-lock.json)。 |
| [qrcode.react](https://github.com/zpao/qrcode.react) | 车机端离线生成二维码。包含 Project Nayuki 的 QR Code Generator，许可见下文。 |
| [FFmpeg](https://ffmpeg.org/) | 容器构建时由 Debian 包管理器安装，用于转码。许可取决于实际构建配置，可在容器内查看 `ffmpeg -L`。 |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) 和 [PyCryptodome](https://www.pycryptodome.org/) | Python 环境中的腾讯视频公开片源信息提取依赖。由 Docker 构建安装，保留各包的许可与声明。 |
| [Emby](https://emby.media/) | 部署者提供的独立媒体服务。 |
| [短剧猫 v0.9.11](https://github.com/kiroswu/hongguo-shortdramabox/releases/tag/v0.9.11) | 可选的独立服务。下载脚本获取上游发布的 Linux x86_64 程序。请遵守[上游说明](https://github.com/kiroswu/hongguo-shortdramabox#readme)中的非商业用途限制。 |

播放器与可选服务通过 HTTP 通信。仓库不提供第三方服务的二进制程序、媒体授权或商标授权。若另行分发包含依赖的构建产物或镜像，请一并审查所含组件的许可和源码提供要求。

## qrcode.react

```text
ISC License

Copyright (c) 2015, Paul O’Shannessy

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
```

## QR Code Generator

```text
MIT License

Copyright (c) Project Nayuki.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

LX 线路地址来自 [VipVideo 的公开线路目录](https://github.com/iodefog/VipVideo/blob/d1af95e737d38df20cd3a6d7cb786475cf4395cc/NewApp/shared/vlist.json)。本项目独立实现 HTTP 客户端，不分发该项目或解析站的播放器代码。第三方服务和媒体各自适用原有条款，详见 README。
