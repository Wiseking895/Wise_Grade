# Christmas report-card figures

Drop high-resolution, **transparent PNG** files into this folder and they are
embedded into the generated report automatically (see
`../christmas.ts` → `loadChristmasFigures`). Convert any WebP source to PNG
first, because PDFKit embeds PNG/JPEG natively. A missing file is rendered as a
subtle placeholder slot so the report never breaks.

The loader trims transparent padding, resizes each figure for its printed size,
compresses it, and caches the result once per process. Restart the server after
replacing an asset.

| File | What it is | Source size |
|---|---|---|
| `garland-top.png` | Evergreen garland with central bow and bells | 1536 × 1024 |
| `garland-bottom.png` | Evergreen garland with central bow and bells | 1536 × 1024 |
| `garland-left.png` | Upright evergreen garland | 1024 × 1536 |
| `garland-right.png` | Upright evergreen garland | 1024 × 1536 |
| `bow.png` | Large glossy red bow | 1536 × 1024 |
| `bells.png` | Gold bells with evergreen and berries | 1536 × 1024 |
| `santa.png` | Santa Claus giving a thumbs-up | 1536 × 1024 |
| `gifts-left.png` | Gift-box cluster with transparent background | 1536 × 1024 |
| `gifts-right.png` | Gift-box cluster with soft green bokeh background | 1536 × 1024 |
| `santa-hat.png` | Santa hat for the pupil-photo frame | 1536 × 1024 |

## Processing notes

- `garland-left.png` and `garland-right.png` include their own bow/bells at the
  top. The loader crops the top 30% so the report keeps a single central bow and
  uses the remaining ornament run as a side swag.
- `gifts-right.png` has a soft green background rather than a clean alpha
  cut-out. The loader applies a feathered elliptical alpha mask so the cluster
  blends into the cream page instead of showing a rectangular block. The
  untouched source is preserved under `.artifacts/christmas/originals/`.
- `docs/references/christmas-frame-reference.png` is a design reference only. It
  is not loaded or rendered.

All assets must be transparent PNG with alpha, print resolution, and
appropriately licensed. No Ghana Coat of Arms or other government emblem may be
used anywhere.
