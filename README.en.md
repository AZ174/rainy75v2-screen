# Rainy75 V2 Bongo Cat and display workbench

[简体中文](README.md)

Fork from [Toooooooday/rainy75v2-bongocat-screen](https://github.com/Toooooooday/rainy75v2-bongocat-screen). The upstream firmware project is [rainy75v2-tft](https://github.com/xixiaotiam1219-lab/rainy75v2-tft).

A local workbench for the Rainy75 V2's original 320×172 IPS display. It adds Bongo Cat, a quick menu, and a status bar. The same media uploader accepts still images and animated GIFs.

![Bongo Cat artwork demo](manual/demo/typing.gif)

## Features

- **4365 display firmware** shows battery, USB / 2.4 GHz / Bluetooth, WIN / Mac, and CAPS. The status bar appears across display slots by default. Press **Fn + Right Ctrl** to toggle it. Install the matching artwork for the typing animation on S1.
- **Fn + Right** opens `MENU`. Hold Fn and use **Up / Down** to navigate or adjust, **Right** to confirm, and **Left** to go back or close it. The menu works over Bongo Cat, still images, GIFs, and stock display pages. It controls the display backlight, keyboard lighting, effects, system volume, and media playback. Use the layout and connection pages to view or switch WIN / Mac, USB, 2.4 GHz, or Bluetooth slots 1–3. Volume controls send media keys and the computer manages the actual volume level.
- **0.71 Connection Menu** sends the current layout mode at power-on or wake, then retries twice within about three seconds. After that it sends an update only when the keyboard's layout mode changes. The controller also handles CAPS synchronization over 2.4 GHz without a background app.
- **One uploader for images and GIFs.** Still images are stored as native RGB565 files. GIF conversion preserves source frame timing where space permits and uses the available space reported by 4365.

## Install and use

1. Download `Rainy75V2-4365-Windows.zip` from GitHub **Releases**, extract it fully, and check for `runtime/`. Close WOBHub and other keyboard utilities. Use a USB data cable and switch the keyboard to wired mode. Run `01-Start.cmd` in desktop Edge or Chrome.
2. Click 「读取设备」 (Read device) and check the original display and chip details. If stock IPS 0.02 cannot report capacity, follow the [installation guide](manual/START-HERE.txt) to use the included capacity probe.
3. Select 「打字猫雨青中文屏幕 4365（连接菜单）」. Verify the image, check the confirmation box, enter display update mode, connect to **PID 0x3078**, then flash and verify. To enable Bongo Cat when the matching artwork is absent, upload 「默认素材 4365」 and switch to S1.
4. For the menu and synchronized indicators, open the **0.71 controller workbench** and confirm that the controller version is **0.71**. Select 「0.71 连接菜单版（配套 4365）」, connect to **PID 0x3079** following the page prompts, then flash and verify. Start with this step if the 4365 display firmware is already installed. Matching CAT.BIN and the S1 marker can be reused if they are already installed.

The display and controller workbenches provide separate recovery options for **stock IPS 0.02** and **stock controller 0.71**. To restore custom slot contents, upload the original image or GIF from your saved copy. See the Chinese [installation](manual/START-HERE.txt), [menu and controller](manual/MAIN-071-MENU.txt), and [troubleshooting](manual/TROUBLESHOOTING.txt) guides.

## Upload an image or GIF

Run `04-Media-Upload.cmd` or choose 「小屏素材上传」 in the workbench. Connect the device, choose a GIF, PNG, JPEG, WebP, or BMP, preview it, then confirm and upload to S1–S4. An upload to S1 takes over the Bongo Cat slot. Use 「恢复打字猫 S1」 to bring back the cat if `CAT.BIN` is still present. Some keyboards or firmware versions expose only a subset of the slots. See the [media guide](manual/GIF-UPLOAD.txt).

To edit the cat's own artwork, run `02-Edit-Artwork.cmd` followed by `03-Build-Artwork.cmd`. Custom builds use the 4365 menu and status bar. Install the generated display firmware together with its matching assets. See the [artwork guide](manual/ASSETS.txt).

## Source and builds

This is the GitHub source tree. Firmware patches are in `firmware/`, the browser workbench in `web/`, artwork in `assets/` and `artwork/`, and prebuilt images in `images/`. The Windows portable runtime is distributed in the release archive.

Serve the workbench using Python 3.10+ from the repository root with `python tools/serve.py`, then open `http://127.0.0.1:8765/web/cat.html`. Offline tests use Node.js 22+. Rebuilding requires Pillow plus Clang and `ld.lld` in the same directory. Substitute your LLVM path in the commands below.

```powershell
python -m pip install Pillow
python tools/build_cat.py --art artwork/original --ips-stock factory/ips-0.02.bin --clang "C:/LLVM/bin/clang.exe" --out build
python tools/build_main_071.py --stock factory/main-0.71.bin --clang "C:/LLVM/bin/clang.exe" --out build/main-071-link
node --test "tests/*.test.mjs"
```

The rebuilt IPS image, assets, and manifest are written to `build/link-screen/`. Factory recovery files and the capacity probe are in `factory/` and `images/`.

## Credits and licensing

The project code retains its [MIT license](LICENSE). See the [third-party notices](THIRD_PARTY_NOTICES.md) for vendor firmware, artwork, and portable runtime credits and licenses.
