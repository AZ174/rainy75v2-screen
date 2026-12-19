# Rainy75 V2 Bongo Cat and display workbench

[简体中文](README.md)

Fork from [Toooooooday/rainy75v2-bongocat-screen](https://github.com/Toooooooday/rainy75v2-bongocat-screen). The upstream firmware project is [rainy75v2-tft](https://github.com/xixiaotiam1219-lab/rainy75v2-tft).

A local workbench for the Rainy75 V2's original 320×172 IPS display. It adds Bongo Cat, a quick menu, and a status bar. The same media uploader accepts still images and animated GIFs.

![Bongo Cat artwork demo](manual/demo/typing.gif)

## Automatic status bar in 4366

This test release pairs **display 4366 with the 0.89 Connection Menu controller**. It uses the [WOBHub](https://www.wobwxe.com/) `20261211-1beta2` controller image. Offline simulations have passed. Flashing on hardware, wireless operation and WOBHub interoperability still need testing.

- **Upgrading from 4365?** If the menu controller is installed, flash only the 4366 display via PID 0x3078. Keep the controller, receiver and existing default artwork. For a custom theme, keep `artwork/edit` and rebuild the custom display first.
- **Lost the menu after a WOBHub update?** Installing stock controller 0.89 replaces the menu patch. Follow step 4 to restore it.
- **Still on controller 0.71?** You can keep using [v4365](https://github.com/AZ174/rainy75v2-screen/releases/tag/v4365). To migrate, back up your keymap and update the controller to 0.89 in WOBHub first. Only use this package with controller 0.89.
- **After the update**, both stock and patched controllers report 0.89. Open the menu with Fn + Right, toggle the bar twice with Fn + Right Ctrl and test CAPS over 2.4 GHz using a second keyboard.

## Features

- **4366 display firmware** shows battery, USB / 2.4 GHz / Bluetooth, WIN / Mac, and CAPS. Entering Bongo Cat or opening MENU shows the bar. GIFs and stills use the full screen, including ordinary media on S1. **Fn + Right Ctrl** toggles the bar temporarily. Switching slots or leaving MENU restores the destination’s default. Install the matching artwork for the typing animation on S1.
- **Fn + Right** opens `MENU`. Hold Fn and use **Up / Down** to navigate or adjust, **Right** to confirm, and **Left** to go back or close it. The menu works over Bongo Cat, still images, GIFs, and stock display pages. It controls the display backlight, keyboard lighting, effects, system volume, and media playback. Use the layout and connection pages to view or switch WIN / Mac, USB, 2.4 GHz, or Bluetooth slots 1–3. Volume controls send media keys and the computer manages the actual volume level.
- **0.89 Connection Menu** sends the current layout mode at power-on or wake, then retries twice within about three seconds. After that it sends an update only when the keyboard's layout mode changes. The controller also handles CAPS synchronization over 2.4 GHz without a background app.
- **One uploader for images and GIFs.** Still images are stored as native RGB565 files. GIF conversion preserves source frame timing where space permits and uses the available space reported by 4366.

## Install and use

1. Download `Rainy75V2-4366-089-Windows.zip` from [GitHub Releases](https://github.com/AZ174/rainy75v2-screen/releases), extract it fully, and check for `runtime/`. Close WOBHub and other keyboard utilities. Use a USB data cable and switch the keyboard to wired mode. Run `01-Start.cmd` in desktop Edge or Chrome.
2. Click 「读取设备」 (Read device) and check the original display and chip details. If stock IPS 0.02 cannot report capacity, follow the [installation guide](manual/START-HERE.txt) to use the included capacity probe.
3. Select 「打字猫雨青中文屏幕 4366（自动状态栏）」. Verify the image, check the confirmation box, enter display update mode, connect to **PID 0x3078**, then flash and verify. To enable Bongo Cat when the matching artwork is absent, upload 「默认素材 4366」 and switch to S1.
4. For the menu and synchronized indicators, run `01-Start.cmd` and open **0.89 主控工作台** and confirm that the controller version is **0.89**. Select 「0.89 连接菜单版（配套 4365／4366）」, connect to **PID 0x3079** following the page prompts, then flash and verify. Start with this step if the 4366 display firmware is already installed. Matching CAT.BIN and the S1 marker can be reused if they are already installed.

The display and controller workbenches provide separate recovery options for **stock IPS 0.02** and **stock controller 0.89**. To restore custom slot contents, upload the original image or GIF from your saved copy. See the Chinese [installation](manual/START-HERE.txt), [menu and controller](manual/MAIN-089-MENU.txt), and [troubleshooting](manual/TROUBLESHOOTING.txt) guides.

## Upload an image or GIF

Run `04-Media-Upload.cmd` or choose 「小屏素材上传」 in the workbench. Connect the device, choose a GIF, PNG, JPEG, WebP, or BMP, preview it, then confirm and upload to S1–S4. An upload to S1 takes over the Bongo Cat slot. Use 「恢复打字猫 S1」 to bring back the cat if `CAT.BIN` is still present. Some keyboards or firmware versions expose only a subset of the slots. See the [media guide](manual/GIF-UPLOAD.txt).

To edit the cat's own artwork, run `02-Edit-Artwork.cmd` followed by `03-Build-Artwork.cmd`. Custom builds use the 4366 menu and status bar. Install the generated display firmware together with its matching assets. See the [artwork guide](manual/ASSETS.txt).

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

The rebuilt IPS image, assets, and manifest are written to `build/link-screen/`. Factory recovery files and the capacity probe are in `factory/` and `images/`.

## Credits and licensing

The project code retains its [MIT license](LICENSE). See the [third-party notices](THIRD_PARTY_NOTICES.md) for vendor firmware, artwork, and portable runtime credits and licenses.
