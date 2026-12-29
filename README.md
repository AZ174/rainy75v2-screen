# Rainy75 V2 打字猫与小屏工作台

[English](README.en.md)

**温馨提示：因为键盘品控有差异，不保证所有rainy75v2均能正常使用，选择下载本固件即了解键盘pcb和屏幕pcb刷入本固件可能造成的损坏。并了解硬件损坏与固件本身无关。**

**本固件仅为学习使用，请在下载后24小时之内删除**

Fork from [Toooooooday/rainy75v2-bongocat-screen](https://github.com/Toooooooday/rainy75v2-bongocat-screen)

适用于 Rainy75 V2 原装 320×172 IPS 小屏。工作台负责安装打字猫、屏幕菜单和状态栏。个人图片和 GIF 在 [WOBHub](https://www.wobwxe.com/) 的「屏幕设置」中管理。

![打字猫动画素材演示](manual/demo/typing.gif)

## 主控 0.90 测试版 · 屏幕 4367

**WOBHub 更新后打字猫还在，Fn＋→ 却打不开菜单？** 如果已安装 4367 和配套素材，只需下载新版便携包，按下方第 1、4 步重装菜单版主控。跳过屏幕和素材安装，保留 S1、壁纸和接收器。

本版只支持 Rainy75 V2 主控 **0.90**，基于 [WOBHub](https://www.wobwxe.com/) 原厂固件 `20261215-1beta1`。已通过离线模拟，菜单版烧录与官方驱动兼容性仍待实机验证。建议先备份键位、宏和个人素材。

- **先核对主控版本。** 仍在 0.89 的用户可继续使用 [原 v4367](https://github.com/AZ174/rainy75v2-screen/releases/tag/v4367)。如需升级，先用 WOBHub 更新到官方 0.90。读到其他版本时请停止，勿用恢复功能跨版本升级。
- **原厂屏幕**可直接选择 4367。工作台会按需先刷容量查询兼容版，再继续安装 4367。只想保留原厂界面并增加芯片查询时，才单独选择「容量查询兼容版」。
- **从 4365／4366 升级屏幕**时，可沿用已安装的配套素材和 S1 标记图。自定义图层请保留 `artwork/edit`，先[重新生成配套固件](manual/ASSETS.txt)。如果刚更新了官方主控，仍需执行第 4 步。

### 安装演示

下方视频录制于 0.89 版。操作流程可参考，下载文件名以本页的 **090** 为准，进入 **0.90 主控工作台** 后请先读取版本。

https://github.com/user-attachments/assets/e0a2cda4-0c22-4b95-818d-e9a439e33dc9

## 功能

- **4367 屏幕**显示电量、USB／2.4G／蓝牙、WIN／Mac 和 CAPS。每次进入 S1 打字猫或打开 MENU，状态栏自动显示。普通图片和 GIF 默认全屏，S1 换成普通素材时也一样。按 Fn＋右 Ctrl 可临时切换，切换槽位或退出菜单时恢复目标画面的默认状态。S1 安装配套素材后可显示随按键活动的打字猫。
- **Fn＋→** 打开 `MENU`。按住 Fn，用 **↑／↓** 选择或调节，**→** 确认，**←** 返回或退出。菜单覆盖打字猫、静态图片、GIF 和原厂显示页面，可调屏幕背光、键盘灯光和灯效，也可控制系统音量及媒体播放。在「系统模式」和「连接模式」中可查看并切换 WIN／Mac、USB、2.4G 和蓝牙 1／2／3。音量页发送媒体键，实时音量由电脑管理。
- **0.90 连接菜单版**在开机或唤醒时发送当前模式，并在约 3 秒内补发两次。随后仅在键盘的 WIN／Mac 模式变化时发送。2.4G 下的 CAPS 同步由主控处理，日常使用无需常驻程序。

## 安装与使用

1. 从 [GitHub Releases](https://github.com/AZ174/rainy75v2-screen/releases) 下载 `Rainy75V2-4367-090-Windows.zip` 并完整解压，确认目录包含 `runtime/`。关闭 WOBHub 等键盘工具，用 USB 数据线直连键盘，切到有线模式。双击 `01-Start.cmd`，在桌面 Edge 或 Chrome 打开工作台。
2. 只连接一把键盘。保留默认 **4367**，勾选确认，点击 **「自动安装 4367」**。首次选择正常键盘 `0x3075`。工作台会自动重连已授权的设备。若出现「连接并继续」，按提示选择屏幕升级设备 `0x3078` 或正常键盘 `0x3075`。全程保持 USB 连接，等到显示「4367 已写入并逐字节校验通过」。
3. 首次启用打字猫时，等待键盘重启，选择「默认素材 4367」，确认覆盖 `CAT.BIN` 和 S1 后点击「上传并核对素材」。切到 S1，若已在 S1，先切走再切回。
4. 打开顶部 **「0.90 主控工作台」**，点「读取有线键盘版本」，选择正常键盘 `0x3075`，确认读到 **0.90**。选择「0.90 连接菜单版」，点「校验镜像」，勾选确认。点「进入主控升级模式」，再选「连接主控升级设备」授权 **`0x3079`**，点「烧录主控并读回校验」。保持有线连接，等键盘重启。原厂和菜单版都会报告 0.90，请唤醒屏幕，按 **Fn＋→** 验证菜单。

需要时，可分别在屏幕和主控工作台恢复原厂 **IPS 0.02** 和 **主控 0.90**。若要恢复原来的槽位内容，请用事先保存的图片或 GIF 重新上传。更多细节见 [安装与恢复](manual/START-HERE.txt)、[菜单与主控](manual/MAIN-090-MENU.txt) 和 [故障排查](manual/TROUBLESHOOTING.txt)。

### 更换壁纸和恢复打字猫

先关闭本地工作台，在 [WOBHub](https://www.wobwxe.com/) 打开「屏幕设置」，选择图片或 GIF 并同步到空闲的**壁纸 2～4**。壁纸 1 是打字猫的启动画面。若覆盖或删除了它，先关闭官网，按第 3 步重新上传配套打字猫素材。

要改打字猫本身的配色和图层，运行 `02-Edit-Artwork.cmd` 和 `03-Build-Artwork.cmd`。自定义屏幕沿用 4367 的菜单和状态栏，请安装本次生成的固件与同一套素材。详见 [图层编辑说明](manual/ASSETS.txt)。

## 源码与构建

此目录为 GitHub 源码仓库。固件补丁在 `firmware/`，工作台在 `web/`，素材与图层在 `assets/` 和 `artwork/`，预编译镜像和清单在 `images/`。仓库自带工作台文件，Windows 便携运行环境随 Releases 附件分发。

本地运行需 Python 3.10+，在仓库根目录执行 `python tools/serve.py` 后打开 `http://127.0.0.1:8765/web/cat.html`。离线测试使用 Node.js 22+。重新构建需要 Pillow 及同目录内的 Clang 和 `ld.lld`，下列命令中的 LLVM 路径请替换为实际安装路径。

```powershell
python -m pip install Pillow
python tools/build_cat.py --art artwork/original --ips-stock factory/ips-0.02.bin --clang "C:/LLVM/bin/clang.exe" --out build
python tools/build_main_090.py --stock factory/main-0.90.bin --clang "C:/LLVM/bin/clang.exe" --out build/main-090-link
node --test "tests/*.test.mjs"
```

`build/main-090-link/` 包含主控镜像和清单。工作台只接受随包发布的主控镜像及其校验值。自编译版本受工具链影响，重新发布前请核对清单及 `web/main-090.mjs` 里的 `LINK_SHA`。可选用 `python -m pip install unicorn==2.1.4` 和 `python tests/main_090_cpu.py` 模拟仓库 `images/` 下的主控镜像，覆盖原厂按键扫描、菜单、状态同步和连接切换。运行 `python tests/screen_bar_cpu.py` 可模拟 4367 屏幕上的槽位切换、菜单超时和顶部重绘。模拟器不连接键盘。

`build/link-screen/` 包含生成的 4367 镜像、素材及清单。运行 `python tests/screen_compat_cpu.py` 可模拟官网屏幕指令，覆盖容量查询版和 4367。`build/probe-screen/` 包含重新生成的容量查询镜像。原厂恢复文件与容量查询镜像位于 `factory/` 和 `images/`。

## 来源与许可

程序源码沿用 [MIT 许可](LICENSE)。原厂固件、素材和便携运行环境的署名及许可见 [第三方声明](THIRD_PARTY_NOTICES.md)。
