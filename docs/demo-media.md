# Demo media

The English demo follows a visit by 20 clients to Bracken Works in Millhaven.
The people, businesses, prices and booking details were invented for this example.
All the documents, web pages and illustrations were made for DeskMuster.

## Wallpapers and Chinese captures

The six two-tone wallpapers in `src/ui/art/wall-*.webp` match the shapes
in [image/wallpaper.py](../image/wallpaper.py). The matching `desk-*.webp`
files show the idle Debian 13 desktops from the original interface design.

We drew a separate wallpaper for imported images, `wall-own.webp`. On a
1600 × 900 canvas filled with `#193957`, the blue stripe (`#367eaa`) joins
the points (960, 0), (1440, 0), (640, 900) and (160, 900).

The Chinese files in `media/demo/screens/` use the original Debian window
and panel captures. The three early idle views show the computers before
work starts. For `screens/own/` we put those windows on the new striped
wallpaper and used the slate desktop's panel for the idle view.
`media/demo/pages/` contains the eight original Chinese sample pages.
The menus, restaurant map, parking plan and documents use fictional data.

The screenshots show the Xfce desktop and panel (GPL-2.0-or-later),
LibreOffice (MPL-2.0) and Chromium (BSD-3-Clause). For individual components,
see the Debian package notices in [the guest inventory](../native/licenses/image.json.gz).

## English guest desktops

The files under `media/demo/en/screens/<flag>/` use the same window captures
on each of the seven wallpapers from `src/ui/art/wall-<flag>.webp`.
We captured Xfce, LibreOffice and Chromium on an isolated Debian desktop
using the guest filesystem and Xvfb. Chromium loaded only local pages.

| WebP file | What the window shows |
| --- | --- |
| `idle` | Xfce with no windows open |
| `writer-half`, `writer` | The draft and final itinerary in Writer |
| `welcome` | Opening remarks in Writer |
| `guests`, `calc`, `seat`, `suppliers` | The guest list, shopping list, seating plan and supplier orders in Calc |
| `web` | A local restaurant guide with original drawings of the three storefronts |
| `park`, `parked` | A local parking form and confirmation with a hand-drawn site map |

## English result pages

LibreOffice exported the sample documents to PDF. We rendered the first page
of each as a WebP image under `media/demo/en/pages/`.

| WebP file | Document |
| --- | --- |
| `names` | Guest list |
| `plan` | Visit itinerary |
| `buy` | Shopping list with two spares per item |
| `food` | Restaurant comparison |
| `seats` | Seating plan |
| `welcome` | Opening remarks |
| `split` | Orders grouped by supplier |

`park.webp` shows the confirmation page cropped from the browser window.

## README captures

We captured both languages in one Linux Electron session. The screenshots
in `docs/media/` use `-en` for English and `-zh` for Simplified Chinese.
The `desktops` screenshots show three computers at work, `takeover` shows
manual control of the itinerary and `results` shows all four finished tasks.

The English recording (`demo.gif`) and Chinese recording (`demo-zh.gif`)
follow the same visit request. We advanced the demo clock to skip waiting
and added a pointer with a ring to mark clicks. Both recordings end by
opening the itinerary. In 0.2.0 the captain reports completion without
checking the files. Open the results and check them yourself.
