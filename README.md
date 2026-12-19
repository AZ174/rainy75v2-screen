# Rainy75 V2 打字猫与小屏工作台

[English](README.en.md)

**温馨提示：因为键盘品控有差异，不保证所有rainy75v2均能正常使用，选择下载本固件即了解键盘pcb和屏幕pcb刷入本固件可能造成的损坏。并了解硬件损坏与固件本身无关。**

**本固件仅为学习使用，请在下载后24小时之内删除**

Fork from [Toooooooday/rainy75v2-bongocat-screen](https://github.com/Toooooooday/rainy75v2-bongocat-screen)，上游固件项目为 [rainy75v2-tft](https://github.com/xixiaotiam1219-lab/rainy75v2-tft)。

给 Rainy75 V2 原装 320×172 IPS 小屏增加打字猫、快捷菜单和自动状态栏，并通过一个本地网页上传静态图片和 GIF。

![打字猫动画素材演示](manual/demo/typing.gif)

## 4366 自动状态栏

本次测试版配套 **4366 屏幕 + 0.89 连接菜单版主控**。基于 [WOBHub](https://www.wobwxe.com/) 的 `20261211-1beta2` 主控镜像。已通过离线模拟，实机刷写、无线连接及 WOBHub 联调待验证。

- **从 4365 升级**。已有菜单版主控和默认素材时，只需刷 4366 屏幕（PID 0x3078）。主控、接收器和素材都可以保留。用自定义图层的用户请保留 `artwork/edit`，先重新生成自定义屏幕。
- **更新官方主控后菜单失效**。WOBHub 更新会覆盖菜单补丁，主控已是官方 0.89 时按第 4 步恢复菜单。
- **主控仍为 0.71**。可继续用 [v4365](https://github.com/AZ174/rainy75v2-screen/releases/tag/v4365)。如需迁移，先备份键位，用 WOBHub 将主控更新到 0.89，再使用本包。其他版本请勿混刷。
- **刷后验证**。原厂版和连接菜单版都回报 0.89。用 Fn＋→ 打开菜单，按 Fn＋右 Ctrl 两次检查状态栏，再用另一把键盘测试 2.4G 下的 CAPS 同步。

## 功能

- **4366 屏幕**显示电量、USB／2.4G／蓝牙、WIN／Mac 和 CAPS。每次进入 S1 打字猫或打开 MENU，状态栏自动显示。普通图片和 GIF 默认全屏，S1 换成普通素材时也一样。按 Fn＋右 Ctrl 可临时切换，切换槽位或退出菜单时恢复目标画面的默认状态。S1 安装配套素材后可显示随按键活动的打字猫。
- **Fn＋→** 打开 `MENU`。按住 Fn，用 **↑／↓** 选择或调节，**→** 确认，**←** 返回或退出。菜单覆盖打字猫、静态图片、GIF 和原厂显示页面，可调屏幕背光、键盘灯光和灯效，也可控制系统音量及媒体播放。新增「系统模式」和「连接模式」，可查看并切换 WIN／Mac、USB、2.4G 和蓝牙 1／2／3。音量页发送媒体键，实时音量由电脑管理。
- **0.89 连接菜单版**在开机或唤醒时发送当前模式，并在约 3 秒内补发两次。随后仅在键盘的 WIN／Mac 模式变化时发送。2.4G 下的 CAPS 同步由主控处理，日常使用无需常驻程序。
- **图片和 GIF 共用上传页面**。静态图片写入屏幕原生 RGB565 槽位，GIF 默认尽量保留原始帧间隔，并按 4366 读取的可用空间计算预算。

## 安装与使用

[安装视频已出](https://github.com/AZ174/rainy75v2-screen/blob/main/Rainy75V2-%E5%B0%8F%E5%B1%8F%E5%B9%95%E5%AE%89%E8%A3%85%E6%95%99%E7%A8%8B.html)

https://github.com/user-attachments/assets/b5899b97-0bc2-46b0-8719-aa280de759db

1. 从 [GitHub Releases](https://github.com/AZ174/rainy75v2-screen/releases) 下载 `Rainy75V2-4366-089-Windows.zip` 并完整解压，确认目录包含 `runtime/`。关闭 WOBHub 等键盘工具，用 USB 数据线直连键盘，切到有线模式。双击 `01-Start.cmd`，在桌面 Edge 或 Chrome 打开工作台。
2. 点「读取设备」，核对原装屏幕和芯片信息。原厂屏幕 0.02 无法返回容量时，先按 [安装说明](manual/START-HERE.txt) 使用包内的容量查询镜像。
3. 选择「打字猫雨青中文屏幕 4366（自动状态栏）」。校验固件、勾选确认、进入升级模式，连接 **PID 0x3078**，再点「烧录并校验」。如要启用打字猫且尚无配套素材，上传「默认素材 4366」后切到 S1。
4. 需要菜单和状态同步功能时，双击 `01-Start.cmd` 后进入「0.89 主控工作台」，读取并确认主控版本为 **0.89**。选择「0.89 连接菜单版（配套 4365／4366）」，按页面提示连接 **PID 0x3079** 并烧录、读回校验。已安装 4366 的键盘可从这一步开始。设备已有配套的 CAT.BIN 和 S1 标记画面时，可直接沿用。

需要时，可分别在屏幕和主控工作台恢复原厂 **IPS 0.02** 和 **主控 0.89**。若要恢复原来的槽位内容，请用事先保存的图片或 GIF 重新上传。更多细节见 [安装与恢复](manual/START-HERE.txt)、[菜单与主控](manual/MAIN-089-MENU.txt) 和 [故障排查](manual/TROUBLESHOOTING.txt)。

## 上传图片或 GIF

打开 `04-Media-Upload.cmd`，或点击工作台顶部「小屏素材上传」。连接设备后选择 GIF、PNG、JPEG、WebP 或 BMP，预览、选 S1～S4，确认覆盖后上传。S1 会替换打字猫画面，已有 `CAT.BIN` 时可点「恢复打字猫 S1」切回动画。部分键盘或固件只允许切换到部分槽位。详见 [素材上传说明](manual/GIF-UPLOAD.txt)。

要改打字猫本身的配色和图层，运行 `02-Edit-Artwork.cmd` 和 `03-Build-Artwork.cmd`。自定义屏幕沿用 4366 的菜单和状态栏，请安装本次生成的固件与同一套素材。详见 [图层编辑说明](manual/ASSETS.txt)。

## 源码与构建

此目录为 GitHub 源码仓库。固件补丁在 `firmware/`，工作台在 `web/`，素材与图层在 `assets/` 和 `artwork/`，预编译镜像和清单在 `images/`。仓库自带工作台文件，Windows 便携运行环境随 Releases 附件分发。

本地运行需 Python 3.10+，在仓库根目录执行 `python tools/serve.py` 后打开 `http://127.0.0.1:8765/web/cat.html`。离线测试使用 Node.js 22+。重新构建需要 Pillow 及同目录内的 Clang 和 `ld.lld`，下列命令中的 LLVM 路径请替换为实际安装路径。

```powershell
python -m pip install Pillow
python tools/build_cat.py --art artwork/original --ips-stock factory/ips-0.02.bin --clang "C:/LLVM/bin/clang.exe" --out build
python tools/build_main_089.py --stock factory/main-0.89.bin --clang "C:/LLVM/bin/clang.exe" --out build/main-089-link
node --test "tests/*.test.mjs"
```

`build/main-089-link/` 包含主控镜像和清单。可选用 `python -m pip install unicorn==2.1.4` 和 `python tests/main_089_cpu.py` 模拟仓库 `images/` 下的主控镜像，覆盖原厂按键扫描、菜单、状态同步和连接切换。运行 `python tests/screen_bar_cpu.py` 可模拟 4366 屏幕上的槽位切换、菜单超时和顶部重绘。模拟器不连接键盘。

`build/link-screen/` 包含生成的 4366 镜像、素材及清单。原厂恢复文件与容量查询镜像位于 `factory/` 和 `images/`。

## 来源与许可

程序源码沿用 [MIT 许可](LICENSE)。原厂固件、素材和便携运行环境的署名及许可见 [第三方声明](THIRD_PARTY_NOTICES.md)。
