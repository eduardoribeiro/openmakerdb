# openmakerdb

Brand-neutral, Git-hosted community database of maker **materials**, **machines** and environment-aware **profiles**. JSON Schema (Draft 2020-12) validated; compiled to static JSON for apps such as Stockroom.

```
schemas/   brand · machine · material · profile (+ common $defs)
data/      brands/ machines/ materials/ profiles/   (file name = id)
dist/v1/   index.json (SHA-256 checksums) · fdm.json · all.json   (generated, not committed)
```

```sh
npm install
npm run validate   # schema + referential checks only
npm run build      # validate, then write dist/v1/*
```

## Profiles

A profile links a `material_id` to **either** a specific `machine_id` **or** a `machine_match` capability filter (`tech_type`, `enclosure`, `heated_chamber`, `kinematics`, `min_build_volume_mm`), with optional `environment` conditions (ambient temperature, humidity, enclosure closed) and `settings`. Consumers should prefer machine-specific profiles over capability matches.

## Contributing

Add a JSON file under `data/<kind>/<id>.json`; `id` must equal the file name. Materials need a `provenance` block (`source`, `upstream_id`, `license`, `last_synced`). CI runs `npm run build` on every PR. Seed entries are marked `source: "seed"` and their numbers are unverified starting points.

Data and schemas: CC0-1.0.

## Publishing

CI publishes `dist/` to GitHub Pages on every push to `main`, so apps can fetch
`https://<owner>.github.io/openmakerdb/v1/index.json`, read the SHA-256 listed there for `fdm.json`, and verify the download.
(One-time setup: repository Settings → Pages → Source: GitHub Actions.)
