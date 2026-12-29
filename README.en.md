# Rainy75 V2 Bongo Cat and display workbench

[简体中文](README.md)

Fork from [Toooooooday/rainy75v2-bongocat-screen](https://github.com/Toooooooday/rainy75v2-bongocat-screen).
For the original Rainy75 V2 320×172 IPS display. Install Bongo Cat, the on-device menu and the status bar locally. Manage personal images and GIFs in **Screen Settings** on [WOBHub](https://www.wobwxe.com/).

![Bongo Cat artwork demo](manual/demo/typing.gif)

## Controller 0.90 beta and display 4367

**Bongo Cat still works but Fn + Right stopped opening the menu after a WOBHub update?** If display 4367 and its assets are already installed, follow steps 1 and 4 only. Keep the display, S1, wallpapers and receiver as they are.

This package supports Rainy75 V2 controller **0.90** only. It uses [WOBHub](https://www.wobwxe.com/) firmware `20261215-1beta1`. Offline simulation passed. Flashing the modified controller and testing it with WOBHub on hardware are still pending. Back up key mappings, macros and personal artwork first.

- **Check the controller version.** To stay on 0.89, use the [original v4367 release](https://github.com/AZ174/rainy75v2-screen/releases/tag/v4367). To upgrade, install official 0.90 in WOBHub first. Stop if the workbench reads any other version. Never use recovery to change versions.
- **Stock display.** Select 4367 directly. The installer checks the chip and flashes the capacity probe only when needed. Select the standalone probe only to keep the factory interface with read-only chip identification.
- **Upgrading the display from 4365 or 4366.** Reuse the matching default assets and S1 marker. For a custom theme, preserve `artwork/edit` and [rebuild your theme](manual/ASSETS.txt) first. If you updated the official controller, complete step 4 as well.

## Features

- **4367 display firmware** shows battery, USB / 2.4 GHz / Bluetooth, WIN / Mac, and CAPS. Entering Bongo Cat or opening MENU shows the bar. GIFs and stills use the full screen, including ordinary media on S1. **Fn + Right Ctrl** toggles the bar temporarily. Switching slots or leaving MENU restores the destination’s default. Install the matching artwork for the typing animation on S1.
- **Fn + Right** opens `MENU`. Hold Fn and use **Up / Down** to navigate or adjust, **Right** to confirm, and **Left** to go back or close it. The menu works over Bongo Cat, still images, GIFs, and stock display pages. It controls the display backlight, keyboard lighting, effects, system volume, and media playback. Use the layout and connection pages to view or switch WIN / Mac, USB, 2.4 GHz, or Bluetooth slots 1–3. Volume controls send media keys and the computer manages the actual volume level.
- **0.90 Connection Menu** sends the current layout mode at power-on or wake, then retries twice within about three seconds. After that it sends an update only when the keyboard's layout mode changes. The controller also handles CAPS synchronization over 2.4 GHz without a background app.

## Install and use

1. Download `Rainy75V2-4367-090-Windows.zip` from [GitHub Releases](https://github.com/AZ174/rainy75v2-screen/releases), extract it fully, and check for `runtime/`. Close WOBHub and other keyboard utilities. Use a USB data cable and switch the keyboard to wired mode. Run `01-Start.cmd` in desktop Edge or Chrome.
2. Connect only one keyboard. Leave **4367** selected, tick the confirmation box and click **「自动安装 4367」**. Select the normal keyboard `0x3075`. Previously authorized devices reconnect automatically. If prompted, click the connection button and select display update mode `0x3078` or the normal keyboard `0x3075` as shown. Keep USB connected until verification of 4367 finishes.
3. For a first installation of Bongo Cat, wait for restart, select 「默认素材 4367」, confirm replacing `CAT.BIN` and S1, and click 「上传并核对素材」. Switch to S1 or leave and re-enter it.
4. Open **0.90 主控工作台**, click 「读取有线键盘版本」, select the wired keyboard `0x3075` and confirm **0.90**. Select 「0.90 连接菜单版」, click 「校验镜像」 and tick the confirmation box. Click 「进入主控升级模式」, then 「连接主控升级设备」 and select **`0x3079`**. Click 「烧录主控并读回校验」. Keep USB connected until verification and restart finish. Both stock and modified firmware report 0.90. Wake the display and press **Fn + Right** to verify the menu.

The display and controller workbenches provide separate recovery options for **stock IPS 0.02** and **stock controller 0.90**. To restore custom slot contents, upload the original image or GIF from your saved copy. See the Chinese [installation](manual/START-HERE.txt), [menu and controller](manual/MAIN-090-MENU.txt), and [troubleshooting](manual/TROUBLESHOOTING.txt) guides.

### Wallpapers and restoring Bongo Cat

Close the local workbench and open **Screen Settings** on [WOBHub](https://www.wobwxe.com/). Sync your image or GIF to an empty **S2–S4** slot. S1 holds the Bongo Cat marker. If it is overwritten or deleted, close WOBHub and repeat step 3 with the matching artwork.

To edit the cat's own artwork, run `02-Edit-Artwork.cmd` followed by `03-Build-Artwork.cmd`. Custom builds use the 4367 menu and status bar. Install the generated display firmware together with its matching assets. See the [artwork guide](manual/ASSETS.txt).

## Source and builds

This is the GitHub source tree. Firmware patches are in `firmware/`, the browser workbench in `web/`, artwork in `assets/` and `artwork/`, and prebuilt images in `images/`. The Windows portable runtime is distributed in the release archive.

Serve the workbench using Python 3.10+ from the repository root with `python tools/serve.py`, then open `http://127.0.0.1:8765/web/cat.html`. Offline tests use Node.js 22+. Rebuilding requires Pillow plus Clang and `ld.lld` in the same directory. Substitute your LLVM path in the commands below.

```powershell
python -m pip install Pillow
python tools/build_cat.py --art artwork/original --ips-stock factory/ips-0.02.bin --clang "C:/LLVM/bin/clang.exe" --out build
python tools/build_main_090.py --stock factory/main-0.90.bin --clang "C:/LLVM/bin/clang.exe" --out build/main-090-link
node --test "tests/*.test.mjs"
```

The controller image and manifest are written to `build/main-090-link/`. The workbench checks the exact controller image hash. Different toolchains may produce different bytes. Before redistributing a rebuild, verify the manifest and `LINK_SHA` in `web/main-090.mjs`. To simulate the packaged controller in `images/`, run `python -m pip install unicorn==2.1.4` and `python tests/main_090_cpu.py`. This checks the stock key scan, menu, status updates and connection selection without accessing hardware. Run `python tests/screen_bar_cpu.py` to simulate the display, including status bar visibility, menu timeout and redraws.

The rebuilt IPS image, assets, and manifest are written to `build/link-screen/`. The probe is rebuilt in `build/probe-screen/`. Run `python tests/screen_compat_cpu.py` to replay stock display commands on both images. Factory recovery files and the capacity probe are in `factory/` and `images/`.

## Credits and licensing

The project code retains its [MIT license](LICENSE). See the [third-party notices](THIRD_PARTY_NOTICES.md) for vendor firmware, artwork, and portable runtime credits and licenses.
