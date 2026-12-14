# 第三方资源与许可

## 程序源码

本仓库 Fork from [Toooooooday/rainy75v2-bongocat-screen](https://github.com/Toooooooday/rainy75v2-bongocat-screen)，上游固件项目为 [rainy75v2-tft](https://github.com/xixiaotiam1219-lab/rainy75v2-tft)。固件补丁源码、构建工具、网页工作台及说明文档沿用根目录 [LICENSE](LICENSE) 中的 MIT 许可，保留原作者署名。

## 原厂固件

`factory/ips-0.02.bin`、原厂恢复镜像，以及 `images/` 中衍生固件所包含的原厂程序，归 WOB 和相关权利人所有。这些二进制不因随包提供而适用 MIT 许可。

`factory/main-0.89.bin` 来自 [WOBHub](https://www.wobwxe.com/) 的 Rainy75 V2 [主控固件 20261211-1beta2](https://www.wobwxe.com/firmware/rainy75v2/20261211-1beta2/main-core.bin)（307628 字节，SHA-256 为 `15fa7d4e7e54bd989150b8520ec43a73c3fd92bd2ce337c80c4927abecd3bb05`），同样归原权利人所有。主控测试工作台沿用本机提供的《RAINY75 V2烧录工具》的 WCH 升级包格式和流程。

## 视觉素材

`artwork/` 中的打字猫图层和相关引用素材归各自权利人所有；本项目的 MIT 许可不统一覆盖这些图片。参考项目如下：

- [Bongo Cat Mver](https://github.com/MMmmmoko/Bongo-Cat-Mver)
- [BongoCat](https://github.com/ayangweb/BongoCat)

本包不包含上述项目的应用、Live2D 模型或资源包。修改和再分发素材时，应保留对应许可与署名。

春季小鸟素材的来源声明为 CC0：

- SpritePilot — [Bird](https://spritepilot.com/free-game-assets/creatures)
- draganasgamesart — [Bird Fly](https://opengameart.org/content/bird-fly)
- misc — [Birds Spritesheet](https://opengameart.org/content/birds-spritesheet)

部分小鸟素材经过镜像、重新配色和缩放。按键字形为预渲染图片，不附带 Windows 字体文件。

## Windows 便携运行环境

完整便携包附带以下组件；仓库文件不包含 `runtime/`。

| 组件 | 包内许可文件 |
| --- | --- |
| CPython | `runtime/python/LICENSE.txt` |
| Pillow | `runtime/python/Pillow-LICENSE.txt` |
| LLVM / Clang / LLD | `runtime/llvm/LICENSE.txt` |

各组件按其随附许可分发，保持原许可文件完整。
