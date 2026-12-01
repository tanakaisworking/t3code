import { ConnectionCatalogDocument } from "@t3tools/client-runtime/platform";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  DesktopConnectionCatalogStore,
  DesktopConnectionCatalogStoreReadError,
  DesktopConnectionCatalogStoreWriteError,
} from "./DesktopConnectionCatalogStore.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";

// Fork-only: the ad-hoc-signed fork build cannot keep a Keychain grant across launches, so the
// catalog lives in an owner-only file instead of Electron safeStorage. A separate file name leaves
// an upstream build's encrypted connection-catalog.json untouched.
export const CATALOG_FILE_NAME = "connection-catalog.plaintext.json";
const CATALOG_FILE_MODE = 0o600;

const decodeCatalog = Schema.decodeOption(Schema.fromJsonString(ConnectionCatalogDocument));

/** @public */
export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const catalogPath = path.join(environment.stateDir, CATALOG_FILE_NAME);

  const read = fileSystem.readFileString(catalogPath).pipe(
    Effect.asSome,
    Effect.catch((error) =>
      error.reason._tag === "NotFound"
        ? Effect.succeed(Option.none<string>())
        : Effect.fail(new DesktopConnectionCatalogStoreReadError({ catalogPath, cause: error })),
    ),
  );

  const writeError =
    (operation: DesktopConnectionCatalogStoreWriteError["operation"], errorPath: string) =>
    (cause: unknown) =>
      new DesktopConnectionCatalogStoreWriteError({ operation, path: errorPath, cause });

  // The client replaces a catalog it cannot decode with an empty one, so copy it aside first.
  const keepUnreadableCatalog = Effect.gen(function* () {
    const readable = yield* read.pipe(
      Effect.map(
        Option.match({
          onNone: () => true,
          onSome: (raw) => Option.isSome(decodeCatalog(raw)),
        }),
      ),
      Effect.orElseSucceed(() => false),
    );
    if (readable) {
      return;
    }
    const keptPath = `${catalogPath}.unreadable-${yield* Clock.currentTimeMillis}`;
    yield* fileSystem
      .copyFile(catalogPath, keptPath)
      .pipe(Effect.mapError(writeError("keep-unreadable-catalog", keptPath)));
    yield* Effect.logWarning("Kept an unreadable connection catalog before replacing it.", {
      keptPath,
    });
  });

  const writeCatalog = Effect.fn("desktop.plaintextConnectionCatalogStore.writeCatalog")(function* (
    catalog: string,
  ) {
    const directory = path.dirname(catalogPath);
    const suffix = (yield* random.uuidV4()).replace(/-/g, "");
    const tempPath = `${catalogPath}.${process.pid}.${suffix}.tmp`;
    yield* fileSystem
      .makeDirectory(directory, { recursive: true })
      .pipe(Effect.mapError(writeError("create-directory", directory)));
    yield* Effect.gen(function* () {
      yield* fileSystem
        .writeFileString(tempPath, catalog, { mode: CATALOG_FILE_MODE })
        .pipe(Effect.mapError(writeError("write-temporary-file", tempPath)));
      yield* fileSystem
        .rename(tempPath, catalogPath)
        .pipe(Effect.mapError(writeError("replace-catalog-file", catalogPath)));
    }).pipe(
      Effect.ensuring(
        fileSystem.remove(tempPath, { force: true }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Could not remove a temporary connection catalog file.", {
              tempPath,
              error,
            }),
          ),
        ),
      ),
    );
  });

  return DesktopConnectionCatalogStore.of({
    get: read.pipe(Effect.withSpan("desktop.plaintextConnectionCatalogStore.get")),
    set: Effect.fn("desktop.plaintextConnectionCatalogStore.set")(function* (catalog) {
      yield* keepUnreadableCatalog;
      yield* writeCatalog(catalog);
      return true;
    }),
  });
});

export const layer = Layer.effect(DesktopConnectionCatalogStore, make);
