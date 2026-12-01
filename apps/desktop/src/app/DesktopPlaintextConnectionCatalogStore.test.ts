import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopConnectionCatalogStore from "./DesktopConnectionCatalogStore.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopPlaintextConnectionCatalogStore from "./DesktopPlaintextConnectionCatalogStore.ts";

const catalog =
  '{"schemaVersion":1,"targets":[],"profiles":[],"credentials":[],"remoteDpopTokens":[],"disabledEnvironmentIds":[]}';

const withStore = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    | DesktopConnectionCatalogStore.DesktopConnectionCatalogStore
    | DesktopEnvironment.DesktopEnvironment
    | FileSystem.FileSystem
    | Path.Path
  >,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "t3-desktop-plaintext-catalog-test-",
    });
    const layerEnvironment = DesktopEnvironment.layer({
      dirname: "/repo/apps/desktop/src",
      homeDirectory: baseDir,
      platform: "darwin",
      processArch: "arm64",
      appVersion: "1.2.3",
      appPath: "/repo",
      isPackaged: true,
      resourcesPath: "/missing/resources",
      runningUnderArm64Translation: false,
    }).pipe(
      Layer.provide(
        Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ T3CODE_HOME: baseDir })),
      ),
    );
    const layerDependencies = Layer.mergeAll(
      layerEnvironment,
      NodeServices.layer,
      NodeCrypto.layer,
    );
    return yield* effect.pipe(
      Effect.provide(
        DesktopPlaintextConnectionCatalogStore.layer.pipe(Layer.provideMerge(layerDependencies)),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer));

const catalogPath = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const path = yield* Path.Path;
  return path.join(environment.stateDir, DesktopPlaintextConnectionCatalogStore.CATALOG_FILE_NAME);
});

describe("DesktopPlaintextConnectionCatalogStore", () => {
  it.effect("persists the catalog in an owner-only file", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        const fileSystem = yield* FileSystem.FileSystem;

        assert.deepStrictEqual(yield* store.get, Option.none());
        assert.isTrue(yield* store.set(catalog));
        assert.deepStrictEqual(yield* store.get, Option.some(catalog));
        assert.strictEqual((yield* fileSystem.stat(yield* catalogPath)).mode & 0o777, 0o600);
      }),
    ),
  );

  it.effect("leaves an upstream encrypted catalog untouched", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const encryptedPath = path.join(environment.stateDir, "connection-catalog.json");
        const encrypted = '{"version":1,"encryptedCatalog":"djEw"}';
        yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
        yield* fileSystem.writeFileString(encryptedPath, encrypted);

        assert.deepStrictEqual(yield* store.get, Option.none());
        assert.isTrue(yield* store.set(catalog));
        assert.strictEqual(yield* fileSystem.readFileString(encryptedPath), encrypted);
      }),
    ),
  );

  it.effect("keeps an unreadable catalog before replacing it", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* catalogPath;
        yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
        yield* fileSystem.writeFileString(path, "not a catalog");

        assert.isTrue(yield* store.set(catalog));

        const kept = (yield* fileSystem.readDirectory(environment.stateDir)).filter((name) =>
          name.startsWith(
            `${DesktopPlaintextConnectionCatalogStore.CATALOG_FILE_NAME}.unreadable-`,
          ),
        );
        assert.strictEqual(kept.length, 1);
        assert.strictEqual(
          yield* fileSystem.readFileString(`${environment.stateDir}/${kept[0]}`),
          "not a catalog",
        );
        assert.deepStrictEqual(yield* store.get, Option.some(catalog));
      }),
    ),
  );
});
