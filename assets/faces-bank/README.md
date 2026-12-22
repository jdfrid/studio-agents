# Faces Bank (מאגר פרצופים)

Reference portraits used by the video pipeline when a run needs a person and the user did not upload cast photos.

Real FaceStudio images are ingested here. Do not commit placeholder or invented production faces.

## Layout

```
assets/faces-bank/
  manifest.json          # registry
  images/                # portrait files named in each face.file
  incoming.example.json  # metadata template for ingest
```

Set `FACES_BANK_DIR` to override this directory (API + worker must see the same files).

## Image constraints

| Rule | Value |
| --- | --- |
| Formats | JPEG, PNG, or WebP |
| Minimum size | 512×512 (fal I2V also needs ≥300px; Gemini refs work better at 512+) |
| Recommended | 1024×1024 |
| Framing | Face centered, looking near camera, plain background |
| Filename | `{id}.jpg` matching `^[a-z0-9][a-z0-9._-]*$` |

## Metadata schema

Each `manifest.faces[]` entry:

| Field | Values |
| --- | --- |
| `id` | Stable slug |
| `file` | Path relative to this folder, usually `images/<id>.jpg` |
| `mimeType` | `image/jpeg` \| `image/png` \| `image/webp` |
| `ageGroup` | `child` \| `young_adult` \| `adult` \| `elderly` |
| `gender` | `male` \| `female` |
| `ethnicity` | `black` \| `white` \| `east_asian` \| `south_asian` \| `middle_eastern` \| `hispanic` \| `mixed` \| `other` |
| `religion` | `none` \| `jewish` \| `jewish_orthodox` \| `jewish_haredi` \| `muslim` \| `christian` \| `christian_orthodox` \| `hindu` \| `buddhist` \| `other` |
| `style` | `everyday` \| `professional` \| `quirky` \| `religious` \| `traditional` |
| `tags` | Free-form match tokens |
| `labelHe` / `labelEn` | UI labels |
| `enabled` | `false` hides the face from selection |

Cover the bank with children, young adults, adults, elderly, men, women, Black, white, and other backgrounds, everyday/professional looks, quirky faces, and religious dress from multiple traditions.

## Ingest FaceStudio exports

1. Put downloaded portraits in a folder.
2. Write a JSON array of metadata (see `incoming.example.json`). `file` is the source filename.
3. Run:

```bash
node scripts/ingest-faces-bank.mjs --from /path/to/facestudio-export --meta /path/to/faces.json
```

The script copies images into `images/`, rewrites `file` to `images/<id>.<ext>`, validates the schema, and updates `manifest.json`. Missing files are skipped. Undersized images are rejected unless `--allow-small` is passed.

Until at least one enabled image exists on disk, selection returns `bank_empty` and the pipeline keeps inventing fictional faces as before.
