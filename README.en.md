# Rainy75 V2 Bongo Cat and display workbench

[简体中文](README.md)

Fork from [Toooooooday/rainy75v2-bongocat-screen](https://github.com/Toooooooday/rainy75v2-bongocat-screen).
For the original Rainy75 V2 320×172 IPS display. Install Bongo Cat, the on-device menu and the status bar locally. Manage personal images and GIFs in **Screen Settings** on [WOBHub](https://www.wobwxe.com/).

![Bongo Cat artwork demo](manual/demo/typing.gif)

## Automatic installation for 4367

This build pairs **display 4367 with the 0.89 Connection Menu controller**. The installer checks the chip and flashes a capacity probe only when needed. The automatic sequence has passed offline simulation and still needs end-to-end hardware testing.

- **Stock screen.** Select 4367 directly. Select the standalone probe only to keep the factory interface with read-only chip identification.
- **Upgrading from 4365 or 4366.** If the matching menu controller and default artwork are installed, only steps 1 and 2 are needed. For a custom theme, preserve `artwork/edit` and [rebuild your theme](manual/ASSETS.txt) first.
- **Menu lost after a WOBHub update.** If the matching screen is installed and the controller now runs stock 0.89, reinstall the menu controller in step 4. For controller 0.71, keep using [v4365](https://github.com/AZ174/rainy75v2-screen/releases/tag/v4365). Do not mix controller versions.

## Features

- **4367 display firmware** shows battery, USB / 2.4 GHz / Bluetooth, WIN / Mac, and CAPS. Entering Bongo Cat or opening MENU shows the bar. GIFs and stills use the full screen, including ordinary media on S1. **Fn + Right Ctrl** toggles the bar temporarily. Switching slots or leaving MENU restores the destination’s default. Install the matching artwork for the typing animation on S1.
- **Fn + Right** opens `MENU`. Hold Fn and use **Up / Down** to navigate or adjust, **Right** to confirm, and **Left** to go back or close it. The menu works over Bongo Cat, still images, GIFs, and stock display pages. It controls the display backlight, keyboard lighting, effects, system volume, and media playback. Use the layout and connection pages to view or switch WIN / Mac, USB, 2.4 GHz, or Bluetooth slots 1–3. Volume controls send media keys and the computer manages the actual volume level.
- **0.89 Connection Menu** sends the current layout mode at power-on or wake, then retries twice within about three seconds. After that it sends an update only when the keyboard's layout mode changes. The controller also handles CAPS synchronization over 2.4 GHz without a background app.

## Install and use

1. Download `Rainy75V2-4367-089-Windows.zip` from [GitHub Releases](https://github.com/AZ174/rainy75v2-screen/releases), extract it fully, and check for `runtime/`. Close WOBHub and other keyboard utilities. Use a USB data cable and switch the keyboard to wired mode. Run `01-Start.cmd` in desktop Edge or Chrome.
2. Connect only one keyboard. Leave **4367** selected, tick the confirmation box and click **「自动安装 4367」**. Select the normal keyboard `0x3075`. Previously authorized devices reconnect automatically. If prompted, click the connection button and select display update mode `0x3078` or the normal keyboard `0x3075` as shown. Keep USB connected until verification of 4367 finishes.
3. For a first installation of Bongo Cat, wait for restart, select 「默认素材 4367」, confirm replacing `CAT.BIN` and S1, and click 「上传并核对素材」. Switch to S1 or leave and re-enter it.
4. For the menu and synchronized indicators, run `01-Start.cmd` and open **0.89 主控工作台** and confirm that the controller version is **0.89**. Select 「0.89 连接菜单版（配套 4365／4366／4367）」, connect to **PID 0x3079** following the page prompts, then flash and verify. Start with this step if the 4367 display firmware is already installed. Matching CAT.BIN and the S1 marker can be reused if they are already installed.

The display and controller workbenches provide separate recovery options for **stock IPS 0.02** and **stock controller 0.89**. To restore custom slot contents, upload the original image or GIF from your saved copy. See the Chinese [installation](manual/START-HERE.txt), [menu and controller](manual/MAIN-089-MENU.txt), and [troubleshooting](manual/TROUBLESHOOTING.txt) guides.

### Wallpapers and restoring Bongo Cat

Close the local workbench and open **Screen Settings** on [WOBHub](https://www.wobwxe.com/). Sync your image or GIF to an empty **S2–S4** slot. S1 holds the Bongo Cat marker. If it is overwritten or deleted, close WOBHub and repeat step 3 with the matching artwork.

To edit the cat's own artwork, run `02-Edit-Artwork.cmd` followed by `03-Build-Artwork.cmd`. Custom builds use the 4367 menu and status bar. Install the generated display firmware together with its matching assets. See the [artwork guide](manual/ASSETS.txt).

## Source and builds

This is the GitHub source tree. Firmware patches are in `firmware/`, the browser workbench in `web/`, artwork in `assets/` and `artwork/`, and prebuilt images in `images/`. The Windows portable runtime is distributed in the release archive.

Serve the workbench using Python 3.10+ from the repository root with `python tools/serve.py`, then open `http://127.0.0.1:8765/web/cat.html`. Offline tests use Node.js 22+. Rebuilding requires Pillow plus Clang and `ld.lld` in the same directory. Substitute your LLVM path in the commands below.

```powershell
python -m pip install Pillow
python tools/build_cat.py --art artwork/original --ips-stock factory/ips-0.02.bin --clang "C:/LLVM/bin/clang.exe" --out build
python tools/build_main_089.py --stock factory/main-0.89.bin --clang "C:/LLVM/bin/clang.exe" --out build/main-089-link
node --test "tests/*.test.mjs"
```

The controller image and manifest are written to `build/main-089-link/`. To simulate the packaged controller in `images/`, run `python -m pip install unicorn==2.1.4` and `python tests/main_089_cpu.py`. This checks the stock key scan, menu, status updates and connection selection without accessing hardware. Run `python tests/screen_bar_cpu.py` to simulate the display, including status bar visibility, menu timeout and redraws.

The rebuilt IPS image, assets, and manifest are written to `build/link-screen/`. The probe is rebuilt in `build/probe-screen/`. Run `python tests/screen_compat_cpu.py` to replay stock display commands on both images. Factory recovery files and the capacity probe are in `factory/` and `images/`.

## Credits and licensing

The project code retains its [MIT license](LICENSE). See the [third-party notices](THIRD_PARTY_NOTICES.md) for vendor firmware, artwork, and portable runtime credits and licenses.
