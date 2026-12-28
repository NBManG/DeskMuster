"""The six desktops of the finished design, drawn as shapes so that their edges are sharp.   wallpaper.py <folder>
Colours and places are those of src/ui/art/wall-*.webp. Computers are told apart by them, so change both together."""
import sys
from PIL import Image, ImageDraw

W, H, FINE = 2560, 1440, 2
DESKS = {                                        # ground, second colour, shapes in parts of the screen
    'teal': ('#15464c', '#2c7c7e', [[(0, 0), (1, 1), (0, 1)]]),
    'ochre': ('#7a4a17', '#b9782e', [[(0, .5), (1, .5), (1, 1), (0, 1)]]),
    'indigo': ('#27315f', '#4c5c9e', [[(0, 0), (.52, .5), (0, 1)]]),
    'moss': ('#37482a', '#64803f', [[(0, 0), (.36, 0), (.36, 1), (0, 1)]]),
    'plum': ('#5a2440', '#8f4467', [[(.5, 0), (1, 0), (1, .5), (.5, .5)], [(0, .5), (.5, .5), (.5, 1), (0, 1)]]),
    'slate': ('#3a444d', '#64727e', [[(0, .36), (1, .36), (1, .64), (0, .64)]]),
}
for name, (ground, second, shapes) in DESKS.items():
    image = Image.new('RGB', (W * FINE, H * FINE), ground)
    for shape in shapes:
        edge = [(round(x * W * FINE) - (0 < x), round(y * H * FINE) - (y == 1)) for x, y in shape]
        ImageDraw.Draw(image).polygon(edge, fill=second)
    image.resize((W, H), Image.BOX).save(f'{sys.argv[1]}/desk-{name}.png', optimize=True)
