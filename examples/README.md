# Messages starter

`messages/` is the source for the downloadable quickstart. It is an ordinary
project with the current configuration, a small API and one guide.

From the repository root, rebuild the download with:

```sh
node packages/typebook/scripts/pack-messages-starter.ts
```

The packer includes an explicit list of teaching files, so local dependencies and
build outputs cannot enter the archive. CI unpacks that ZIP into a clean project,
installs the packed package, builds the site and queries a type from its source.
Run that qualification locally after packing `typebook`:

```sh
node packages/typebook/scripts/qualify-messages.ts
```

The older `docs/media/messages-*.png` captures show the previous starter preview;
current guides use live source components.
