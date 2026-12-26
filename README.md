# Anime Pilot

An anime character built entirely from code in [Clay Engine](https://clayengine.com). No Blender, no mesh generator, and no model file in this repo: she bakes herself from TypeScript in under a minute.

![The pilot from four sides](docs/pilot.jpg)

- **Body, face, hair and clothes** are computed from tables of numbers measured on drawings: 253,000 triangles
- **Eyes drawn by a shader** from curves, so they stay sharp in close-ups, blink, and glisten as the view moves
- **Hair and coat** swing on springs and rest on her body
- **Every step** comes from numbers too, in six paces from a stroll to a sprint

![Her face from the front, three-quarter and side](docs/face.jpg)

## Bake and run

Made with Clay 0.5.8. From this folder:

```sh
clay run
```

The first run bakes her into `assets/models/pilot.glb` (15 MB), then opens the viewer. Left and right arrows change her pace, and dragging turns the view.

To see that she really is code, change a number, such as a height in `HEM` in `models/coat.ts`, and run it again: her coat comes out shorter or longer.

## How she is made

Stills from the making-of film:

| | |
|---|---|
| ![Rows of numbers become her head](docs/body.jpg) | ![Her hair grows strand by strand](docs/hair.jpg) |
| **Body.** Each row is a slice: height, width, depth. A surface is laid round the slices. | **Hair.** Strands follow points traced from the drawings. |
| ![Dragging numbers changes the length of her coat](docs/edit.jpg) | ![An eye beside the code that draws it](docs/eye.jpg) |
| **Clothes.** A coat is a sheet through cross-sections. Change the hem and it is recut. | **Eyes.** No texture, only curves and colours in a shader. |
| ![Bone weights shown as colours](docs/rig.jpg) | ![Her run beside the numbers that make it](docs/run.jpg) |
| **Rig.** Every point knows which bones carry it. | **Movement.** Speed, lean, knees and arms are one short table for each pace. |

## Where things are

| | |
|---|---|
| `models/pilot.ts` | Puts her together. Start here |
| `models/bones.ts`, `rig.ts` | Her skeleton and proportions |
| `models/figure.ts`, `head.ts`, `hair.ts` | Bare body, head and hair |
| `models/torso.ts`, `legs.ts`, `coat.ts` | What she wears |
| `models/form.ts`, `sculpt.ts` | The shape tools everything is made with |
| `models/gaits.ts`, `moves.ts` | Her paces and other moves |
| `src/player/face.ts`, `toon.ts` | Eyes and face, two-tone light and outline |
| `src/player/springs.ts` | Swinging hair and cloth |

`clay test tests/studio.ts --size 1000x1000 -- full bust face` photographs her from all sides.

## What is not computed on the spot

- The drawings she was measured from are not in this repo. Comments that name one, such as `7-back.png`, only say where a number comes from.
- The coat's folds and the prints on her belt and trousers are three small pictures in `assets/textures/`. The scripts in `tools/` draw two of them (Python with Pillow). The third is her emblem.
- Bone names and their resting directions are those of Clay's starter mannequin, so clips made for it fit her.

## License

[MIT](LICENSE)
