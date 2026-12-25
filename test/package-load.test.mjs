import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";

const cwd = fileURLToPath(new URL("../", import.meta.url));

test("Pi loads the local package without extension errors or warnings", async (t) => {
  const agentDir = await mkdtemp(join(tmpdir(), "pi-tp-usage-"));
  t.after(() => rm(agentDir, { recursive: true, force: true }));

  const loader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager: SettingsManager.inMemory(),
    additionalExtensionPaths: [cwd],
    noExtensions: true,
    noContextFiles: true,
  });
  await loader.reload();

  const result = loader.getExtensions();
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings ?? [], []);
  assert.deepEqual(result.extensions.map(({ path }) => path), [join(cwd, "index.ts")]);
});
