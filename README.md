# openmakerdb

Brand-neutral, Git-hosted community database of maker **materials**, **machines** and environment-aware **profiles** (FDM and SLA/resin today; laser, plotter and CNC later). JSON Schema (Draft 2020-12) validated and compiled to static JSON for apps such as Stockroom. All catalogue data lives here; apps consume it and never feed it.

```
schemas/   brand · machine · material · accessory · profile (+ common $defs), schema_version 2
data/      brands/ machines/<brand>/ materials/<brand>/ accessories/ profiles/      (file name = id)
sources/   upstream registry, pinned SHAs (*.lock.json), brand/class aliases
scripts/   build-dist.ts · sync-ofd.ts · sync-spoolmandb.ts · lib/
dist/v1/   index.json (SHA-256) · all.json · fdm.json · sla.json · color-index.json · NOTICE.md   (generated, not committed)
```

```sh
npm ci
npm test           # schema fixtures, normalisers, merge rules
npm run build      # validate every record, then write dist/v1/*
npm run sync:ofd -- --update        # re-pin upstream to its latest commit and merge
npm run sync:spoolmandb -- --update
```

## Data sources and licences

Licensing is **per record**. Original contributions are CC0-1.0. Imported records keep their upstream licence in `provenance`, and the build writes `dist/v1/NOTICE.md` with the required notices.

| Source | Licence | Used for |
|---|---|---|
| [Open Filament Database](https://github.com/SimplyPrint/open-filament-database) (SimplyPrint) | MIT | brands, materials, variants, sizes |
| [SpoolmanDB](https://github.com/Donkie/SpoolmanDB) | MIT | enrichment: spool types and tare weights, finishes, extra variants |

Data courtesy of the Open Filament Database and SpoolmanDB; see `LICENSES/` and `NOTICE.md`.

### Sync rules

- Upstreams are pinned by commit SHA (`sources/*.lock.json`); the weekly `sync-upstreams` workflow moves the pin and opens a **pull request**, never a push to `main`.
- Records match by external id, then brand + class + normalised name. Near-misses are reported, not merged. Records from the same source with different upstream ids never merge.
- Precedence for upstream-owned fields: OFD, then SpoolmanDB; a lower source only fills gaps. Fields listed in a record's `locked_fields` are never touched.
- Syncs never modify `machines/` or `profiles/`, never delete, and are idempotent (a second run changes nothing).

## Profiles

A profile links a `material_id` to **either** a specific `machine_id` **or** a `machine_match` capability filter (`tech_type`, `enclosure`, `heated_chamber`, `kinematics`, `min_build_volume_mm`), with optional `variant_id`, `environment` (ambient temperature, relative humidity, enclosure state, FEP type), `settings` and a `trust` tier. SLA settings are strict canonical units: `layer_height_um` as integer microns, lift/retract speeds in mm/s.

## Accessories and colour index

`accessory` records cover build plates, hotends, dryers, multi-material systems (AMS/CFS) and label printers. Each has a
`category`, strict per-category `specs`, and links to machines by id (`compatible_machine_ids`, checked at build time) and/or a
`compatible_match` capability filter. AMS/CFS units are separate records linked to machines, not part of the machine record.

`color-index.json` is generated: one entry per distinct hex with the variants that use it and the closest other colours
(CIEDE2000, up to 6 within ΔE 8). Multi-colour spools are not indexed.

## Contributing

Add a JSON file under `data/<kind>/...<id>.json`; `id` must equal the file name. Every record needs `provenance` and profiles need `trust`. CI runs typecheck, tests and `npm run build` on every PR. Machine specs must come from the manufacturer; do not copy from sites whose terms restrict reuse.

## Publishing

CI publishes `dist/` to GitHub Pages on every push to `main`: `https://<owner>.github.io/openmakerdb/v1/index.json` lists the SHA-256 of each bundle. (One-time setup: Settings → Pages → Source: GitHub Actions.)

## Licence

Original data and schemas: CC0-1.0 (see `LICENSE`). Imported records: their upstream licence, per `provenance`.
